/** The session page's code, which a page that leads to one can fetch early. */
export const loadWorkspace = () => import('./workspace-shell').then((m) => m.WorkspaceShell);
