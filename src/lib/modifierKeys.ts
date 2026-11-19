// The "alternate action" modifier for links, toggles, table rows and
// file-system buttons (a target entry with "shiftKey": true): Shift, Ctrl, or
// Cmd on a Mac, where Ctrl+click opens the context menu instead.
export const isAltActionEvent = (
    event: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } | null | undefined,
): boolean => {
    return !!event && (!!event.shiftKey || !!event.ctrlKey || !!event.metaKey);
};
