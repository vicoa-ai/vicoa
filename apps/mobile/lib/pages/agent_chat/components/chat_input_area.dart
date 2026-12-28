import 'dart:async';

import 'package:app_settings/app_settings.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '/custom_code/actions/index.dart' as actions;
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';
import '/pages/agent_chat/agent_chat_model.dart';
import '/pages/agent_chat/components/add_to_chat_actions.dart';
import '/pages/agent_chat/components/annotations_chip.dart';
import '/pages/agent_chat/components/pending_attachment.dart';
import '/pages/agent_chat/components/chat_agent_picker.dart';
import '/pages/agent_chat/components/chat_usage_indicator.dart';
import '/pages/agent_chat/components/composer_primary_button.dart';
import '/pages/agent_chat/components/voice_dictation_bar.dart';
import '/pages/agent_chat/components/voice_dictation_button.dart';
import '/pages/common/session_actions.dart';
import '/pages/snack_bar/snack_bar_widget.dart';

/// Isolated chat input area widget to prevent rebuilds of the parent widget
/// when user is typing or voice state changes.
class ChatInputArea extends StatelessWidget {
  const ChatInputArea({
    Key? key,
    required this.model,
    required this.onSendMessage,
    required this.onPickAgent,
    required this.onRequestAutoScroll,
    required this.onOpenWebPreview,
    this.onOpenFiles,
    this.usageKey,
  }) : super(key: key);

  final AgentChatModel model;
  final Future<void> Function(String message) onSendMessage;
  final VoidCallback onPickAgent;
  final VoidCallback onRequestAutoScroll;
  final VoidCallback onOpenWebPreview;
  // Opens the Files screen for the current session. Null hides the folder
  // button (e.g. legacy sessions that pre-date the machine_id column).
  final VoidCallback? onOpenFiles;
  /// For the page to open its sheet from a slash command.
  final GlobalKey<ChatUsageIndicatorState>? usageKey;

  @override
  Widget build(BuildContext context) {
    const controlButtonGap = 2.0;
    return RepaintBoundary(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4.0),
        child: model.canSendMessages() && model.isVoiceDictationVisible
            ? VoiceDictationBar(
                state: model.voiceDictationUiState!,
                elapsed: model.voiceElapsedDuration,
                recorderController: model.voiceRecorderController,
                confirmEnabled: model.canConfirmVoiceInput,
                onCancel: () async {
                  HapticFeedback.lightImpact();
                  await model.stopDictation(cancel: true);
                },
                onConfirm: () async {
                  HapticFeedback.mediumImpact();
                  await model.stopDictation(commitToInput: true);
                  if (!model.isVoiceDictationVisible &&
                      model.speechErrorMessage?.isNotEmpty == true &&
                      context.mounted) {
                    await _showVoiceError(
                        context,
                        model.speechErrorMessage!,
                        model.shouldOpenSpeechSettings);
                  }
                },
              )
            : _buildTextInputContainer(context, controlButtonGap),
      ),
    );
  }

  /// Builds the on-demand rate-limit fetch for the usage indicator, or null
  /// (keep in-band windows) for agents the daemon has no fetcher for (see
  /// `providersWithUsageFetcher`) or a session with no recorded machine.
  /// Mirrors the web's `usageFetchLimits` guard.
  Future<List<UsageWindow>?> Function()? _usageFetch() {
    final provider = model.usageProviderId();
    if (!providerHasUsageFetcher(provider)) return null;
    final machineId = model.machineId;
    if (machineId == null || machineId.isEmpty) return null;
    return () => fetchProviderUsageWindows(
        call: actions.VicoaWsClient.instance.callRpc,
        machineId: machineId,
        provider: provider!);
  }

  /// Text alone, a transcript annotation, or at least one picked image (uploads
  /// happen at send time); blocked while a send-time upload is already in flight.
  bool _canSubmit(String message) =>
      (message.trim().isNotEmpty || model.annotations.isNotEmpty || model.pendingAttachments.isNotEmpty) &&
      !model.hasUploadingAttachments;

  Widget _buildTextInputContainer(
      BuildContext context, double controlButtonGap) {
    final canSend = model.canSendMessages();
    return Container(
      margin: const EdgeInsetsDirectional.fromSTEB(8.0, 0, 8.0, 12.0),
      padding: const EdgeInsetsDirectional.fromSTEB(10.0, 8.0, 10.0, 12.0),
      decoration: BoxDecoration(
        color:
            FlutterFlowTheme.of(context).secondaryText.withValues(alpha: 0.05),
        borderRadius: BorderRadius.circular(24.0),
        border: Border.all(
          color:
              FlutterFlowTheme.of(context).secondaryText.withValues(alpha: 0.2),
          width: 1.0,
        ),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (model.annotations.isNotEmpty) ...[
            AnnotationsChip(composer: model),
            const SizedBox(height: 6.0),
          ],
          if (model.pendingAttachments.isNotEmpty) ...[
            PendingAttachmentStrip(
              attachments: model.pendingAttachments,
              onRemove: model.removePendingAttachment,
              onRetry: model.retryAttachmentUpload,
            ),
            const SizedBox(height: 6.0),
          ],
          Container(
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(20.0),
            ),
            child: Focus(
              onKeyEvent: (node, event) {
                if (!canSend) return KeyEventResult.ignored;
                if (event is KeyDownEvent &&
                    event.logicalKey == LogicalKeyboardKey.enter &&
                    !HardwareKeyboard.instance.isShiftPressed) {
                  final message = model.messageController.markdown;
                  if (_canSubmit(message) && !model.isSendingMessage) {
                    FocusScope.of(context).unfocus();
                    onRequestAutoScroll();
                    model.isSendingMessage = true;
                    onSendMessage(message);
                  }
                  return KeyEventResult.handled;
                }
                return KeyEventResult.ignored;
              },
              child: Actions(
                actions: model.messageController.clipboardActions,
                child: TextFormField(
                controller: model.messageController,
                contextMenuBuilder: model.messageController.buildContextMenu,
                focusNode: model.messageFocusNode,
                enabled: canSend,
                minLines: 1,
                maxLines: 7,
                keyboardType: TextInputType.multiline,
                scrollPhysics: const BouncingScrollPhysics(),
                textCapitalization: TextCapitalization.sentences,
                textInputAction: TextInputAction.newline,
                onChanged: (text) {
                  model.filterSlashCommands(text);
                  model.filterFileMentions(text);
                  model.filterReferences(text);
                },
                decoration: InputDecoration(
                  // A stopped agent gets its own copy — "session ended" would
                  // be wrong for a session that can simply be resumed. One
                  // that a send resumes says so.
                  hintText: model.resumeOnSendHint(AppLocalizations.of(context)) ??
                      (canSend
                          ? AppLocalizations.of(context).chatInputPlaceholder
                          : (model.liveStateHint(AppLocalizations.of(context)) ??
                              AppLocalizations.of(context).chatInputSessionEnded)),
                  hintStyle: FlutterFlowTheme.of(context).bodyMedium.override(
                        color: FlutterFlowTheme.of(context).secondaryText,
                        fontSize: 17.0,
                      ),
                  border: InputBorder.none,
                  enabledBorder: InputBorder.none,
                  focusedBorder: InputBorder.none,
                  disabledBorder: InputBorder.none,
                  contentPadding: const EdgeInsetsDirectional.all(8.0),
                ),
                style: FlutterFlowTheme.of(context).bodyMedium.override(
                      fontSize: 17.0,
                    ),
              ),
              ),
            ),
          ),
          const SizedBox(height: 4.0),
          Row(children: [
            // "+" button sits at the leftmost slot — opens the Add-to-chat
            // sheet whose options insert "@" / "#" / "/" into the message box
            // so the chat input's onChanged runs filterFileMentions /
            // filterReferences / filterSlashCommands. Wrapped in its own IgnorePointer+Opacity
            // because the gear pill (next in the row) is intentionally
            // tappable when !canSend, so we can't share the inner-row
            // IgnorePointer that disables the rest of the controls.
            IgnorePointer(
              ignoring: !canSend,
              child: Opacity(
                opacity: canSend ? 1.0 : 0.4,
                child: Material(
                  color: Colors.transparent,
                  child: InkWell(
                    borderRadius: BorderRadius.circular(20.0),
                    onTap: () {
                      HapticFeedback.lightImpact();
                      FocusManager.instance.primaryFocus?.unfocus();
                      // Claude and OpenCode surface both skills and commands
                      // through the same slash trigger; Codex only has
                      // commands.
                      final hasSkills = const {'claude', 'opencode'}.contains(model.resolveSlashCommandAgentId());
                      showAddToChatMenu(
                        context: context,
                        controller: model.messageController,
                        focusNode: model.messageFocusNode,
                        fileMention: model,
                        slashCommand: model,
                        reference: model,
                        hasSkills: hasSkills,
                        onPhotoLibrary: () => model.pickImageFromLibrary(),
                        onTakePhoto: () => model.takePhotoAndAttach(),
                        onChooseFiles: () => model.pickFilesAndAttach(),
                      );
                    },
                    child: Tooltip(
                      message: AppLocalizations.of(context).chatInputAddToChat,
                      child: Container(
                        width: 40.0,
                        height: 40.0,
                        alignment: Alignment.center,
                        child: Icon(
                          Icons.add_rounded,
                          color: FlutterFlowTheme.of(context).secondaryText,
                          size: 22.0,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
            SizedBox(width: controlButtonGap),
            // Stays tappable for a session that takes no messages: the sheet
            // still says what it ran with.
            if (hasAgentToShow(model)) ...[
              _settingsButton(context),
              SizedBox(width: controlButtonGap),
            ],
            // Folder icon ALWAYS renders — it's the primary FilesScreen
            // entry and we don't want it disappearing on users. It sits
            // outside the !canSend gate below (FilesScreen has its own
            // offline surface) and also outside the onOpenFiles-null gate
            // (legacy sessions with no machine_id get a snackbar on tap
            // explaining why files aren't available, instead of a
            // mysteriously missing button).
            Material(
              color: Colors.transparent,
              child: InkWell(
                borderRadius: BorderRadius.circular(20.0),
                onTap: () {
                  HapticFeedback.lightImpact();
                  FocusManager.instance.primaryFocus?.unfocus();
                  if (onOpenFiles != null) {
                    onOpenFiles!();
                  } else {
                    showModalBottomSheet(
                      context: context,
                      isScrollControlled: true,
                      backgroundColor: Colors.transparent,
                      barrierColor: Colors.transparent,
                      builder: (ctx) => Padding(
                        padding: MediaQuery.viewInsetsOf(ctx),
                        child: SnackBarWidget(
                          content:
                              AppLocalizations.of(context).chatInputCliOutdated,
                          waitTime: 3000,
                        ),
                      ),
                    );
                  }
                },
                child: Tooltip(
                  message: AppLocalizations.of(context).chatInputBrowseFiles,
                  child: Container(
                    width: 40.0,
                    height: 40.0,
                    alignment: Alignment.center,
                    child: Icon(
                      Icons.folder_outlined,
                      color: FlutterFlowTheme.of(context).secondaryText,
                      size: 20.0,
                    ),
                  ),
                ),
              ),
            ),
            SizedBox(width: controlButtonGap),
            Expanded(child: IgnorePointer(
              ignoring: !canSend,
              child: Opacity(
                opacity: canSend ? 1.0 : 0.4,
                child: Row(
                  children: [
              // Context-window + rate-limit usage (Claude + Codex) sits right
              // after the folder button. Ring only here; details open in
              // a bottom sheet. Self-hides when the session reports no usage.
              // On Claude sessions, opening the sheet also refreshes the
              // Session/Weekly rate-limit windows from the machine's daemon
              // (the in-band ones only update at end of turn).
              ChatUsageIndicator(
                  key: usageKey,
                  usage: SessionUsage.fromInstanceData(model.instanceData),
                  fetchLimits: _usageFetch()),
              Expanded(
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (model.latestWebPreviewUrl?.isNotEmpty == true) ...[
                        Material(
                          color: Colors.transparent,
                          child: InkWell(
                            borderRadius: BorderRadius.circular(20.0),
                            onTap: () {
                              HapticFeedback.lightImpact();
                              FocusManager.instance.primaryFocus?.unfocus();
                              onOpenWebPreview();
                            },
                            child: Tooltip(
                              message: AppLocalizations.of(context)
                                  .chatInputOpenWebPreview,
                              child: Container(
                                width: 40.0,
                                height: 40.0,
                                alignment: Alignment.center,
                                child: Icon(
                                  Icons.language_rounded,
                                  color: FlutterFlowTheme.of(context)
                                      .secondaryText,
                                  size: 20.0,
                                ),
                              ),
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
              const SizedBox(width: 8.0),
              _buildVoiceButton(context),
              const SizedBox(width: 8.0),
              _buildSendButton(context),
                  ],
                ),
              ),
            )),
          ]),
        ],
      ),
    );
  }

  Widget _settingsButton(BuildContext context) => Material(
        color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(20.0),
          onTap: () {
            HapticFeedback.lightImpact();
            onPickAgent();
          },
          child: Tooltip(
            message: AppLocalizations.of(context).agentPickerTitle,
            child: SizedBox.square(dimension: 40.0, child: Icon(Icons.settings_outlined, size: 20.0, color: FlutterFlowTheme.of(context).secondaryText)),
          ),
        ),
      );

  Widget _buildVoiceButton(BuildContext context) {
    return VoiceDictationButton(
      isSpeechInitializing: model.isSpeechInitializing,
      shouldOpenSpeechSettings: model.shouldOpenSpeechSettings,
      onPressed: () async {
        HapticFeedback.lightImpact();
        FocusScope.of(context).unfocus();
        await model.startDictation();
        if (!model.isVoiceDictationVisible &&
            model.speechErrorMessage?.isNotEmpty == true &&
            context.mounted) {
          await _showVoiceError(context, model.speechErrorMessage!,
              model.shouldOpenSpeechSettings);
        }
      },
    );
  }

  /// Send, doubling as Stop while a turn runs and the composer is empty.
  /// Listens to the text controller itself: plain typing doesn't rebuild the
  /// composer, and the first character has to bring Send back.
  Widget _buildSendButton(BuildContext context) {
    return ListenableBuilder(
      listenable: model.messageController,
      builder: (context, _) => ComposerPrimaryButton(
        isSending: model.isSendingMessage,
        showStop: shouldShowComposerStop(
            canSend: model.canSendMessages(),
            agentWorking: model.isAgentWorking,
            hasContent: model.messageController.text.trim().isNotEmpty || model.annotations.isNotEmpty || model.pendingAttachments.isNotEmpty),
        onStop: () async {
          HapticFeedback.mediumImpact();
          final result = await model.sendInterrupt();
          if (!context.mounted) return;
          final l10n = AppLocalizations.of(context);
          switch (result) {
            case StopResult.stopped:
            case null:
              break;
            case StopResult.unanswered:
              unawaited(SessionActions.showSnack(context, l10n.chatInputStopUnanswered, waitTime: SessionActions.errorSnackMs));
            case StopResult.notSent:
              unawaited(SessionActions.showSnack(context, l10n.chatInputStopFailed, waitTime: SessionActions.errorSnackMs));
          }
        },
        onSend: () async {
          HapticFeedback.mediumImpact();
          final message = model.messageController.markdown;
          if (_canSubmit(message)) {
            FocusScope.of(context).unfocus();
            onRequestAutoScroll();
            model.isSendingMessage = true;
            await onSendMessage(message);
          }
        },
      ),
    );
  }

  Future<void> _showVoiceError(
      BuildContext context, String message, bool shouldOpenSettings) async {
    await showModalBottomSheet(
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      enableDrag: false,
      context: context,
      builder: (context) {
        return SnackBarWidget(
          content: message,
          waitTime: 2000,
        );
      },
    );
    if (shouldOpenSettings) {
      await Future.delayed(const Duration(milliseconds: 500));
      await AppSettings.openAppSettings();
      model.shouldOpenSpeechSettings = false;
    }
  }
}
