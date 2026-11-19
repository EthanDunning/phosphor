import React, { FC, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import "../ModulesPanel/style.scss";
import "../FeedbackDialog/style.scss";
import "./style.scss";

// SUPPORT > [HELP]: every keyboard shortcut Phosphor listens for, in one window.

interface ShortcutGroup {
    title: string;
    rows: Array<[string, string]>;
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
    {
        title: "Anywhere",
        rows: [
            ["Shift + H", "Show / hide the header"],
        ],
    },
    {
        title: "Terminal",
        rows: [
            ["Shift + Space", "Skip the typing animation on the current screen"],
            ["Ctrl + Shift + L", "Bypass a login (submits its first credential)"],
            ["Shift or Ctrl + click", "Alternate action on a link, toggle or list, where the module defines one (Cmd on a Mac)"],
            ["Press and hold", "Same as Shift / Ctrl + click, on touch screens"],
        ],
    },
    {
        title: "Prompts and logins",
        rows: [
            ["Letters / numbers", "Type"],
            ["Backspace", "Delete the last character"],
            ["Enter", "Submit the command (or the username, then the password)"],
            ["Tap the prompt", "Open the phone keyboard (tap elsewhere to close it)"],
        ],
    },
    {
        title: "Dialogs",
        rows: [
            ["Esc", "Close the dialog"],
            ["Enter", "Close the dialog (when it has no buttons)"],
        ],
    },
    {
        title: "File-system screens",
        rows: [
            ["Up / Down", "Move within the focused list"],
            ["Left / Right", "Switch between the folder list and the file list"],
            ["Enter", "Open a folder's files or a subfolder, or activate a button"],
            ["Shift or Ctrl + Enter / click", "Use a button's alternate action (e.g. a Warden override)"],
            ["Home / End", "Jump to the first / last entry"],
            ["Backspace / Esc", "Go up out of a subfolder, then back to the folder list"],
        ],
    },
    {
        title: "Data tables",
        rows: [
            ["Up / Down", "Move the row cursor"],
            ["Enter", "Open the selected row"],
            ["1 – 9", "Sort by that column (again to reverse)"],
            ["/", "Search (or click / tap the QUERY line)"],
            ["Esc", "Clear the search"],
            ["Left / Right", "Previous / next page (PgUp / PgDn too)"],
        ],
    },
    {
        title: "Module Creator text fields",
        rows: [
            ["Ctrl + B", "**Bold**"],
            ["Ctrl + I", "*Italic*"],
            ["Ctrl + U", "__Underline__"],
            ["Ctrl + Shift + X", "~~Strikethrough~~"],
        ],
    },
    {
        title: "Feedback",
        rows: [
            ["Ctrl + Enter", "Send the message"],
        ],
    },
];

export interface HelpDialogProps {
    open: boolean;
    onClose: () => void;
}

// The shortcut groups are laid out in pages that fit the window: each group is
// measured at the current column width, then packed into one column (phones)
// or two, page after page. PREV / NEXT (or the arrow keys, or a swipe) flip
// pages, and resizing the window repacks them.
const COLUMN_GAP_PX = 24;
const MIN_COLUMN_EM = 15; // two columns once both fit at this width
const NARROW_COLUMN_EM = 19; // below this, a shortcut's keys sit above its description
const SWIPE_PX = 50;

// a run of one group's rows; a group too long for the space left continues
// in the next column (or page) under a "(cont.)" heading
interface GroupSlice {
    group: number;
    start: number;
    end: number;
}

interface PageLayout {
    columns: number;
    pages: GroupSlice[][][]; // page -> column -> slices
}

interface GroupMetrics {
    header: number; // heading height, up to the first row
    rows: number[];
    margin: number; // space after the group
}

const packGroups = (metrics: GroupMetrics[], maxHeight: number, columns: number): GroupSlice[][][] => {
    const pages: GroupSlice[][][] = [];
    let page: GroupSlice[][] = [];
    let column: GroupSlice[] = [];
    let used = 0;
    const nextColumn = () => {
        page.push(column);
        column = [];
        used = 0;
        if (page.length === columns) {
            pages.push(page);
            page = [];
        }
    };
    metrics.forEach(({ header, rows, margin }, group) => {
        let row = 0;
        while (row < rows.length) {
            // a heading needs at least one of its rows under it
            if (column.length && used + header + rows[row] > maxHeight) {
                nextColumn();
            }
            const start = row;
            used += header;
            while (row < rows.length && (row === start || used + rows[row] <= maxHeight)) {
                used += rows[row];
                row++;
            }
            column.push({ group, start, end: row });
            if (row < rows.length) {
                nextColumn();
            } else {
                used += margin;
            }
        }
    });
    if (column.length) {
        page.push(column);
    }
    if (page.length) {
        pages.push(page);
    }
    return pages;
};

const renderGroup = (group: ShortcutGroup, start = 0, end = group.rows.length) => (
    <section key={`${group.title}:${start}`} className="help-dialog__group">
        <h3>{group.title}{start > 0 ? " (cont.)" : ""}</h3>
        <dl>
            {group.rows.slice(start, end).map(([keys, action]) => (
                <div key={keys + action} className="help-dialog__row">
                    <dt>{keys}</dt>
                    <dd>{action}</dd>
                </div>
            ))}
        </dl>
    </section>
);

const HelpDialog: FC<HelpDialogProps> = ({ open, onClose }) => {
    const titleId = useId();
    const closeRef = useRef<HTMLButtonElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const measureRef = useRef<HTMLDivElement>(null);
    const swipeStartRef = useRef<number | null>(null);
    const [size, setSize] = useState<{ width: number; height: number; em: number } | null>(null);
    const [layout, setLayout] = useState<PageLayout | null>(null);
    const [page, setPage] = useState(0);

    const pageCount = layout ? layout.pages.length : 1;
    const currentPage = Math.min(page, pageCount - 1);
    const turnPage = useCallback((delta: number) => {
        setPage((current) => Math.max(0, Math.min(pageCount - 1, Math.min(current, pageCount - 1) + delta)));
    }, [pageCount]);

    // Esc closes and the arrow keys turn pages; capture phase so the terminal
    // underneath doesn't also react
    useEffect(() => {
        if (!open) {
            return;
        }
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onClose();
            } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                event.preventDefault();
                event.stopPropagation();
                turnPage(event.key === "ArrowRight" ? 1 : -1);
            }
        };
        document.addEventListener("keydown", handleKeyDown, true);
        return () => document.removeEventListener("keydown", handleKeyDown, true);
    }, [open, onClose, turnPage]);

    useEffect(() => {
        if (open) {
            setPage(0);
            closeRef.current?.focus();
        }
    }, [open]);

    // the space the pages get
    useLayoutEffect(() => {
        const body = bodyRef.current;
        if (!open || !body) {
            return;
        }
        const update = () => {
            const width = body.clientWidth;
            const height = body.clientHeight;
            const em = parseFloat(getComputedStyle(body).fontSize) || 16;
            setSize((previous) => (previous && previous.width === width && previous.height === height && previous.em === em
                ? previous
                : { width, height, em }));
        };
        update();
        const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
        observer?.observe(body);
        window.addEventListener("resize", update);
        return () => {
            observer?.disconnect();
            window.removeEventListener("resize", update);
        };
    }, [open]);

    const columns = size && size.width >= 2 * MIN_COLUMN_EM * size.em + COLUMN_GAP_PX ? 2 : 1;
    const columnWidth = size ? Math.floor((size.width - COLUMN_GAP_PX * (columns - 1)) / columns) : 0;
    const narrow = !!size && columnWidth < NARROW_COLUMN_EM * size.em;

    // measure every group at the column width, then pack them into pages
    useLayoutEffect(() => {
        const measure = measureRef.current;
        if (!open || !size || !measure || !size.height) {
            return;
        }
        const metrics = (Array.from(measure.children) as HTMLElement[]).map((section): GroupMetrics => {
            const top = section.getBoundingClientRect().top;
            const rowRects = (Array.from(section.querySelectorAll(".help-dialog__row")) as HTMLElement[]).map((row) => row.getBoundingClientRect());
            return {
                header: rowRects.length ? rowRects[0].top - top : section.getBoundingClientRect().height,
                // each row up to the next one, so any gap between rows counts
                rows: rowRects.map((rect, index) => (index + 1 < rowRects.length ? rowRects[index + 1].top - rect.top : rect.height)),
                margin: parseFloat(getComputedStyle(section).marginBottom) || 0,
            };
        });
        setLayout({ columns, pages: packGroups(metrics, size.height, columns) });
    }, [open, size, columns, columnWidth, narrow]);

    if (!open) {
        return null;
    }

    const columnClassName = "help-dialog__column" + (narrow ? " is-narrow" : "");

    return (
        <div
            className="modules-panel feedback-dialog help-dialog"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                    onClose();
                }
            }}
        >
            <div className="feedback-dialog__box help-dialog__box" role="dialog" aria-modal="true" aria-labelledby={titleId}>
                <div className="modules-panel__header">
                    <h2 id={titleId}>Keyboard Shortcuts</h2>
                </div>
                <p className="help-dialog__note">
                    Shortcuts are ignored while you&apos;re typing in a prompt, login or text field.
                </p>
                <div
                    ref={bodyRef}
                    className="help-dialog__body"
                    onTouchStart={(event) => {
                        swipeStartRef.current = event.touches.length === 1 ? event.touches[0].clientX : null;
                    }}
                    onTouchEnd={(event) => {
                        const start = swipeStartRef.current;
                        swipeStartRef.current = null;
                        if (start === null || !event.changedTouches.length) {
                            return;
                        }
                        const delta = event.changedTouches[0].clientX - start;
                        if (Math.abs(delta) >= SWIPE_PX) {
                            turnPage(delta < 0 ? 1 : -1);
                        }
                    }}
                >
                    {layout && (
                        <div
                            key={currentPage}
                            className="help-dialog__page"
                            style={{ gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`, columnGap: COLUMN_GAP_PX }}
                        >
                            {(layout.pages[currentPage] || []).map((column, columnIndex) => (
                                <div key={columnIndex} className={columnClassName}>
                                    {column.map((slice) => renderGroup(SHORTCUT_GROUPS[slice.group], slice.start, slice.end))}
                                </div>
                            ))}
                        </div>
                    )}
                    {/* every group at the column width, invisible, for measuring */}
                    <div
                        ref={measureRef}
                        className={columnClassName + " help-dialog__measure"}
                        style={{ width: columnWidth || undefined }}
                        aria-hidden="true"
                    >
                        {SHORTCUT_GROUPS.map((group) => renderGroup(group))}
                    </div>
                </div>
                <div className="feedback-dialog__actions help-dialog__actions">
                    {pageCount > 1 && (
                        <div className="help-dialog__nav">
                            <button
                                type="button"
                                className="modules-panel__button"
                                disabled={currentPage === 0}
                                aria-label="Previous page"
                                onClick={() => turnPage(-1)}
                            >
                                [◄ PREV]
                            </button>
                            <span className="help-dialog__page-count" aria-live="polite">
                                {currentPage + 1} / {pageCount}
                            </span>
                            <button
                                type="button"
                                className="modules-panel__button"
                                disabled={currentPage >= pageCount - 1}
                                aria-label="Next page"
                                onClick={() => turnPage(1)}
                            >
                                [NEXT ►]
                            </button>
                        </div>
                    )}
                    <button ref={closeRef} type="button" className="modules-panel__button help-dialog__close" onClick={onClose}>[CLOSE]</button>
                </div>
            </div>
        </div>
    );
};

export default HelpDialog;
