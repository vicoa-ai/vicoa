"""Task timeline — comments, reactions, activity, subscribers (collab §3.5).

Kept out of `task_queries` because that module is already the projects+tasks
CRUD surface and this is a second, differently-shaped concern.

**Scoping.** None of these tables carries `user_id` — a comment's author need
not be the task's owner once sharing lands, so there is no single owning user to
filter on. Every entry point here therefore takes an already-resolved `Task`
that the caller obtained through the user-scoped `task_queries.get_task`, which
is what keeps the house rule intact.
"""

import logging
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.orm import Session

from shared import access, task_dispatch, task_wakeups
from shared.database import (
    AgentInstance,
    AgentStatus,
    AgentType,
    Task,
    TaskActivity,
    TaskComment,
    TaskReaction,
    TaskSubscriber,
    TaskWakeup,
    User,
)
from shared.database.agent_profile_models import AgentProfile
from shared.database.reactions import is_emoji

from ..models import (
    MAX_NAMED_REACTORS,
    PrincipalResponse,
    TaskActivityResponse,
    TaskCommentQuestion,
    TaskCommentResponse,
    TaskReactionSummary,
    TaskSessionRef,
    TaskTimelineResponse,
)

logger = logging.getLogger(__name__)

# A principal reference as it appears on a row: ('user' | 'agent', id).
PrincipalRef = tuple[str, UUID]


class CommentNotFoundError(Exception):
    """The comment doesn't exist, isn't on this task, or is already deleted."""


class UnknownReactionError(Exception):
    """The reaction value isn't an emoji."""


class AssigneeNotFoundError(Exception):
    """The assignee isn't one of this user's users/agent profiles."""


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


# --- Principals -------------------------------------------------------------


def resolve_principals(
    db: Session, refs: set[PrincipalRef]
) -> dict[PrincipalRef, PrincipalResponse]:
    """Batch-resolve (type, id) pairs to renderable principals.

    Two queries for a whole page rather than one per row. A reference that no
    longer resolves (deleted user, deleted agent profile) is returned as a
    named-but-idless principal so the thread stays readable instead of showing
    a blank author.
    """
    resolved: dict[PrincipalRef, PrincipalResponse] = {}
    user_ids = {rid for kind, rid in refs if kind == "user"}
    agent_ids = {rid for kind, rid in refs if kind == "agent"}

    if user_ids:
        for user in db.query(User).filter(User.id.in_(user_ids)).all():
            resolved[("user", user.id)] = PrincipalResponse(
                type="user",
                id=user.id,
                # display_name only — an email must never reach a shared or
                # public surface (§10.4), and this serializer feeds both.
                name=user.display_name,
                avatar_image_uri=user.avatar_image_uri,
                emoji=user.avatar_emoji,
                updated_at=user.updated_at,
            )
    if agent_ids:
        for profile in (
            db.query(AgentProfile).filter(AgentProfile.id.in_(agent_ids)).all()
        ):
            resolved[("agent", profile.id)] = PrincipalResponse(
                type="agent",
                id=profile.id,
                name=profile.name,
                avatar_image_uri=profile.avatar_image_uri,
                emoji=profile.emoji,
                character=profile.character,
                color=profile.color,
                updated_at=profile.updated_at,
            )

    for ref in refs:
        if ref not in resolved:
            kind, _ = ref
            resolved[ref] = PrincipalResponse(
                type="user" if kind == "user" else "agent",
                id=None,
                name="Deleted user" if kind == "user" else "Deleted agent",
            )
    return resolved


# --- Reactions --------------------------------------------------------------


def _reaction_summaries(
    db: Session, user_id: UUID, targets: list[tuple[str, UUID]]
) -> dict[tuple[str, UUID], list[TaskReactionSummary]]:
    """Counts per (target, emoji), who reacted, and whether `user_id` did.

    The reactor names come back in the same aggregate rather than as a second
    query per pill: a page can carry dozens of pills, and "who reacted" is a
    hover away on every one of them.
    """
    if not targets:
        return {}
    target_ids = [tid for _, tid in targets]
    rows = db.execute(
        select(
            TaskReaction.target_type,
            TaskReaction.target_id,
            TaskReaction.emoji,
            func.count().label("n"),
            func.bool_or(TaskReaction.user_id == user_id).label("mine"),
            # Oldest first, so the order a tooltip reads in is the order people
            # actually reacted rather than whatever the planner returns.
            func.array_agg(
                aggregate_order_by(TaskReaction.user_id, TaskReaction.created_at)
            ).label("user_ids"),
        )
        .where(TaskReaction.target_id.in_(target_ids))
        .group_by(TaskReaction.target_type, TaskReaction.target_id, TaskReaction.emoji)
    ).all()

    # One principal lookup for every reactor on the page, not one per pill.
    named: set[PrincipalRef] = set()
    for row in rows:
        for reactor_id in row.user_ids[:MAX_NAMED_REACTORS]:
            named.add(("user", reactor_id))
    principals = resolve_principals(db, named) if named else {}

    out: dict[tuple[str, UUID], list[TaskReactionSummary]] = {}
    for target_type, target_id, emoji, count, mine, user_ids in rows:
        out.setdefault((target_type, target_id), []).append(
            TaskReactionSummary(
                emoji=emoji,
                count=int(count),
                reacted=bool(mine),
                reactors=[
                    principals[("user", reactor_id)]
                    for reactor_id in user_ids[:MAX_NAMED_REACTORS]
                ],
            )
        )
    # Most-used first, then by emoji so ties don't shuffle between renders.
    # There is no offered-set order to sort by any more — reactions are open.
    for summaries in out.values():
        summaries.sort(key=lambda s: (-s.count, s.emoji))
    return out


def toggle_reaction(
    db: Session, user_id: UUID, target_type: str, target_id: UUID, emoji: str
) -> bool:
    """Add the reaction, or remove it if it's already there. True = now on."""
    if not is_emoji(emoji):
        raise UnknownReactionError(emoji)
    existing = (
        db.query(TaskReaction)
        .filter(
            TaskReaction.target_type == target_type,
            TaskReaction.target_id == target_id,
            TaskReaction.user_id == user_id,
            TaskReaction.emoji == emoji,
        )
        .first()
    )
    if existing is not None:
        db.delete(existing)
        db.commit()
        return False
    db.add(
        TaskReaction(
            target_type=target_type,
            target_id=target_id,
            user_id=user_id,
            emoji=emoji,
        )
    )
    db.commit()
    return True


# --- Subscribers ------------------------------------------------------------


def subscribe(db: Session, task_id: UUID, user_id: UUID, reason: str) -> None:
    """Idempotent auto-subscribe. The first reason wins — an explicit 'manual'
    is never downgraded by a later automatic one."""
    existing = (
        db.query(TaskSubscriber)
        .filter(TaskSubscriber.task_id == task_id, TaskSubscriber.user_id == user_id)
        .first()
    )
    if existing is not None:
        return
    db.add(TaskSubscriber(task_id=task_id, user_id=user_id, reason=reason))


# --- Comments ---------------------------------------------------------------


def resolve_thread_root(db: Session, task: Task, parent_comment_id: UUID) -> UUID:
    """The root a reply to `parent_comment_id` should hang off.

    Threads are one level deep (see `TaskComment`), so a reply *to a reply* is
    re-pointed at that reply's root rather than rejected: the person clicking
    "Reply" under a nested comment means "answer in this thread", and refusing
    them would be a rule about our schema, not about what they asked for.
    """
    parent = (
        db.query(TaskComment)
        .filter(TaskComment.id == parent_comment_id, TaskComment.task_id == task.id)
        .first()
    )
    # A deleted parent still anchors a thread — its replies are still on screen
    # under the tombstone, and "Reply" there has to keep working.
    if parent is None:
        raise CommentNotFoundError("Parent comment not found")
    return parent.parent_comment_id or parent.id


def create_comment(
    db: Session,
    task: Task,
    user_id: UUID,
    body: str,
    *,
    parent_comment_id: UUID | None = None,
    author: PrincipalRef | None = None,
    agent_instance_id: UUID | None = None,
    ask_user_id: UUID | None = None,
) -> TaskComment:
    """Post a comment as `user_id`, or as `author` when an agent wrote it.

    `author` is how an agent-authored comment gets its own name in the timeline:
    the agent-facing API resolves the calling session's agent profile and passes
    ('agent', profile_id). `user_id` still governs *scope* — the comment lands on
    a task that user owns either way. `agent_instance_id` is the session it was
    posted from, already checked to be the caller's.

    `ask_user_id` makes it a question to that person: the agent that wrote it
    waits for their reply (a `reply` wakeup, plans/todos/task-questions-
    waiting-on.md). The caller has already checked that an agent is asking and
    that the person can see the task.
    """
    author_type, author_id = author or ("user", user_id)
    if ask_user_id is not None and author_type != "agent":
        raise ValueError("only an agent asks a question")
    root_id = (
        resolve_thread_root(db, task, parent_comment_id)
        if parent_comment_id is not None
        else None
    )
    comment = TaskComment(
        task_id=task.id,
        project_id=task.project_id,
        parent_comment_id=root_id,
        author_type=author_type,
        author_id=author_id,
        agent_instance_id=agent_instance_id,
        body=body,
    )
    db.add(comment)
    # Only when the human is the one talking. An agent commenting through this
    # user's API key is not that user choosing to follow the thread.
    if author_type == "user" and author_id == user_id:
        subscribe(db, task.id, user_id, "commenter")
    # A person's comment may be for an agent: queue its reply
    # (plans/todos/task-assignment-agents.md, C1). Agent comments never are.
    db.flush()
    reached = task_dispatch.on_comment_created(db, task, comment)
    # After routing, which reads the wakeups this comment fires: those of the
    # agents it reached.
    task_wakeups.on_comment_created(db, task, comment, reached)
    if ask_user_id is not None:
        task_wakeups.ask(
            db,
            task,
            agent_profile_id=author_id,
            person_id=ask_user_id,
            comment=comment,
            instance_id=agent_instance_id,
        )
    _notify_people(db, task, comment, asked=ask_user_id)
    db.commit()
    return comment


def _notify_people(
    db: Session, task: Task, comment: TaskComment, *, asked: UUID | None
) -> None:
    """Tell the person a question asks, and the people a comment @mentions.

    A mention reaches only someone who can see the task, never the author, and
    not the person this same comment asks (one push is enough). Both follow
    the task from then on (`mentioned`)."""
    mentioned = task_dispatch.mentioned_user_ids(comment.body)
    if asked is None and not mentioned:
        return
    from servers.shared.task_notifications import (
        notify_task_mentioned_after_commit,
        notify_task_question_after_commit,
    )

    author_ref: PrincipalRef = (comment.author_type, comment.author_id)
    author_name = resolve_principals(db, {author_ref})[author_ref].name or (
        "An agent" if comment.author_type == "agent" else "Someone"
    )
    if asked is not None:
        subscribe(db, task.id, asked, "mentioned")
        notify_task_question_after_commit(
            db,
            task,
            addressee_id=asked,
            asker_name=author_name,
            comment_id=comment.id,
            body=comment.body,
        )
    if not mentioned:
        return
    skip = {asked}
    if comment.author_type == "user":
        skip.add(comment.author_id)
    audience = access.task_audience(db, task)
    people = [uid for uid in mentioned if uid in audience and uid not in skip]
    for person in people:
        subscribe(db, task.id, person, "mentioned")
    notify_task_mentioned_after_commit(
        db,
        task,
        user_ids=people,
        author_name=author_name,
        comment_id=comment.id,
        body=comment.body,
    )


def _own_comment(db: Session, task: Task, comment_id: UUID, user_id: UUID):
    comment = (
        db.query(TaskComment)
        .filter(TaskComment.id == comment_id, TaskComment.task_id == task.id)
        .first()
    )
    if comment is None or comment.deleted_at is not None:
        raise CommentNotFoundError("Comment not found")
    # Editing and deleting are the author's alone — the task owner does not
    # inherit the right to rewrite someone else's words.
    if comment.author_type != "user" or comment.author_id != user_id:
        raise CommentNotFoundError("Comment not found")
    return comment


def update_comment(
    db: Session, task: Task, comment_id: UUID, user_id: UUID, body: str
) -> TaskComment:
    comment = _own_comment(db, task, comment_id, user_id)
    comment.body = body
    comment.edited_at = _utcnow()
    db.commit()
    return comment


def delete_comment(db: Session, task: Task, comment_id: UUID, user_id: UUID) -> None:
    """Soft delete: the row stays so the thread keeps its shape and reactions
    and cross-references don't dangle; the text stops being served."""
    comment = _own_comment(db, task, comment_id, user_id)
    comment.deleted_at = _utcnow()
    task_wakeups.on_comment_deleted(db, comment)
    db.commit()


# --- Timeline ---------------------------------------------------------------


def thread_order(comments: list[TaskComment]) -> list[TaskComment]:
    """Roots oldest-first, each immediately followed by its replies.

    Serving the list already threaded means a client that wants the tree reads
    `parent_comment_id` and one that just wants to print the conversation (the
    CLI, mobile's first pass) can walk the list straight through. A reply whose
    root somehow isn't in the list is emitted as a root rather than dropped —
    a comment that exists must be readable.
    """
    replies: dict[UUID, list[TaskComment]] = {}
    by_id = {c.id: c for c in comments}
    roots: list[TaskComment] = []
    for comment in sorted(comments, key=lambda c: c.created_at):
        parent_id = comment.parent_comment_id
        if parent_id is not None and parent_id in by_id:
            replies.setdefault(parent_id, []).append(comment)
        else:
            roots.append(comment)
    ordered: list[TaskComment] = []
    for root in roots:
        ordered.append(root)
        ordered.extend(replies.get(root.id, ()))
    return ordered


def _session_refs(db: Session, viewer_id: UUID, ids: set[UUID]) -> list[TaskSessionRef]:
    """The sessions in `ids` that `viewer_id` may open — their own, or one
    shared to them by any path — by name. The rest are left out on purpose: a
    teammate reading a shared task must not learn what the owner's private
    sessions are called."""
    if not ids:
        return []
    rows = (
        db.query(AgentInstance.id, AgentInstance.name, AgentType.name)
        .join(AgentType, AgentType.id == AgentInstance.agent_type_id)
        .filter(
            AgentInstance.id.in_(ids),
            AgentInstance.status != AgentStatus.DELETED,
            (AgentInstance.user_id == viewer_id)
            | AgentInstance.id.in_(access.shared_instance_select(viewer_id)),
        )
        .all()
    )
    return [
        TaskSessionRef(id=row[0], name=row[1], agent_type_name=row[2]) for row in rows
    ]


def _instance_id_of(details: dict | None) -> UUID | None:
    raw = (details or {}).get("agent_instance_id")
    try:
        return UUID(str(raw)) if raw else None
    except ValueError:
        return None


def _question(
    wakeup: TaskWakeup | None, principals: dict[PrincipalRef, PrincipalResponse]
) -> TaskCommentQuestion | None:
    """A question comment's state, from the reply wakeup it registered. A
    fired wakeup reads as answered; an ended one gives its reason."""
    if wakeup is None or wakeup.wait_for_user_id is None:
        return None
    return TaskCommentQuestion(
        addressee=principals[("user", wakeup.wait_for_user_id)],
        closed_at=wakeup.ended_at,
        closed_reason=(  # type: ignore[arg-type]
            "answered" if wakeup.state == "fired" else wakeup.ended_reason
        ),
    )


def build_timeline(db: Session, task: Task, user_id: UUID) -> TaskTimelineResponse:
    """Everything the task-detail timeline renders, in one round trip."""
    comments = thread_order(
        db.query(TaskComment)
        .filter(TaskComment.task_id == task.id)
        .order_by(TaskComment.created_at.asc())
        .all()
    )
    activity = (
        db.query(TaskActivity)
        .filter(TaskActivity.task_id == task.id)
        .order_by(TaskActivity.created_at.asc())
        .all()
    )

    people = sorted(access.task_audience(db, task), key=str)
    refs: set[PrincipalRef] = {(c.author_type, c.author_id) for c in comments}
    questions = task_wakeups.questions_by_comment(db, [c.id for c in comments])
    refs |= {
        ("user", w.wait_for_user_id) for w in questions.values() if w.wait_for_user_id
    }
    refs |= {("user", person) for person in people}
    refs |= {
        (str(a.actor_type), a.actor_id)
        for a in activity
        if a.actor_type in ("user", "agent") and a.actor_id is not None
    }
    principals = resolve_principals(db, refs)
    reactions = _reaction_summaries(
        db, user_id, [("comment", c.id) for c in comments] + [("task", task.id)]
    )
    session_ids = {c.agent_instance_id for c in comments if c.agent_instance_id}
    session_ids |= {
        instance_id
        for a in activity
        if (instance_id := _instance_id_of(a.details)) is not None
    }
    if task.created_in_instance_id is not None:
        session_ids.add(task.created_in_instance_id)

    return TaskTimelineResponse(
        reactions=reactions.get(("task", task.id), []),
        sessions=_session_refs(db, user_id, session_ids),
        people=sorted(
            (
                principals[("user", person)]
                for person in people
                if principals[("user", person)].id is not None
            ),
            key=lambda p: (p.id != user_id, (p.name or "").lower()),
        ),
        comments=[
            TaskCommentResponse(
                id=c.id,
                task_id=c.task_id,
                parent_comment_id=c.parent_comment_id,
                author=principals[(c.author_type, c.author_id)],
                agent_instance_id=c.agent_instance_id,
                body=None if c.deleted_at else c.body,
                kind="system" if c.kind == "system" else "comment",
                reactions=reactions.get(("comment", c.id), []),
                question=_question(questions.get(c.id), principals),
                created_at=c.created_at,
                edited_at=c.edited_at,
                deleted_at=c.deleted_at,
            )
            for c in comments
        ],
        activity=[
            TaskActivityResponse(
                id=a.id,
                actor=(
                    principals.get((str(a.actor_type), a.actor_id))
                    if a.actor_id is not None
                    else (
                        PrincipalResponse(type="system", name="Vicoa")
                        if a.actor_type == "system"
                        else None
                    )
                ),
                action=a.action,
                details=a.details or {},
                created_at=a.created_at,
            )
            for a in activity
        ],
    )
