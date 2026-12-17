import React, { Component, ReactElement, Suspense } from "react";
import { isAltActionEvent } from "../../lib/modifierKeys";

// css
import "./style.scss";
import "./alien.scss";

// modules
import { nanoid } from "nanoid";
import { openExternalUrl } from "../../lib/safeUrl";
import { isTerminalInputActive } from "../../lib/terminalInput";

// components
import Teletype from "../Teletype";
import Link from "../Link";
import Text from "../Text";
import Bitmap from "../Bitmap";
import Prompt, { PROMPT_DEFAULT } from "../Prompt";
import LoginPrompt from "../LoginPrompt";
import Toggle from "../Toggle";
import List from "../List";
import Dropdown from "../Dropdown";
import DataTable from "../DataTable";
import ReportComposer from "../ReportComposer";
import type { MainframePhase } from "../MainframeGame/shared";

import Modal from "../Modal";
import Scanlines from "../Scanlines";

import transformerSfx from "../../assets/incr-ss-ark/transformer.mp3"; // 128k re-encode of transformer.wav (11.5 MB)
import powerOnSfx from "../../assets/incr-ss-ark/sound effects/poweron.mp3";
import powerOffSfx from "../../assets/incr-ss-ark/sound effects/poweroff.mp3";
import charSingle01Sfx from "../../assets/incr-ss-ark/sound effects/ui_hacking_charsingle_01.wav";
import charSingle02Sfx from "../../assets/incr-ss-ark/sound effects/ui_hacking_charsingle_02.wav";
import charSingle03Sfx from "../../assets/incr-ss-ark/sound effects/ui_hacking_charsingle_03.wav";
import charSingle04Sfx from "../../assets/incr-ss-ark/sound effects/ui_hacking_charsingle_04.wav";
import charSingle05Sfx from "../../assets/incr-ss-ark/sound effects/ui_hacking_charsingle_05.wav";
import charSingle06Sfx from "../../assets/incr-ss-ark/sound effects/ui_hacking_charsingle_06.wav";
import charEnter01Sfx from "../../assets/incr-ss-ark/sound effects/ui_hacking_charenter_01.wav";
import charEnter02Sfx from "../../assets/incr-ss-ark/sound effects/ui_hacking_charenter_02.wav";
import charEnter03Sfx from "../../assets/incr-ss-ark/sound effects/ui_hacking_charenter_03.wav";
import charScrollSfx from "../../assets/incr-ss-ark/sound effects/ui_hacking_charscroll.wav";
import charScrollLoopSfx from "../../assets/incr-ss-ark/sound effects/ui_hacking_charscroll_lp.wav";
import {
    getTerminalScript,
    TerminalScript,
    TerminalScriptActionMeta,
    TerminalScriptApi,
} from "../../scripts/terminal";
import { buildModuleStyleSheet, getFontSizeClassName, parseFontSize } from "../../lib/textStyle";

// the mainframe game is only used by one script, so it is loaded on demand
const MainframeGame = React.lazy(() => import("../MainframeGame"));

interface AppState {
    screens: Screen[];
    dialogs: any[];
    activeScreenId: string;
    activeElementId: string; // which element, if any, is active
    activeDialogId: string; // which element, if any, is active
    loadingQueue: any[];
    status: AppStatus;

    renderScanlines: boolean; // should scanlines be enabled?
    skipTextAnimation: boolean; // skip teletype animation for the active screen
    shutdownTextStage: 0 | 1 | 2 | 3 | 4 | 5;
    shutdownFxActive: boolean;

    // "alien" terminal skin state (unused by the classic skin)
    alienSelectedIndex: number; // which folder/menu link is highlighted (left column)
    alienItemIndex: number; // which sub-section is highlighted (top-right list)
    alienColumn: "folders" | "items"; // which list the keyboard currently drives
    alienOpenScreenId: string | null; // a screen a link opened in the body (not a listed file)
    alienFolderPath: AlienPathEntry[]; // subfolders opened inside the selected folder, outermost first
}

// a subfolder opened inside a file-system folder (a "filesystem" screen)
interface AlienPathEntry {
    id: string;
    label: string;
}

// one entry of the file list (top right) of a file-system screen
interface AlienItem {
    label: string;
    content: Screen | null; // a file: shown in the body
    link: any; // the link it came from (a button when its target is an array)
    folder: Screen | null; // a subfolder: opens in the list
}

interface AlienFileBodyProps {
    elements: any[];
    renderStatic: (element: any, index: number) => ReactElement | null;
    renderActive: (element: any, index: number, onDone: () => void) => ReactElement | null;
}

// Types a file's elements out one after another, like a classic screen, and
// leaves the finished ones interactive. Keyed by the file, so opening another
// file starts over.
const AlienFileBody = ({ elements, renderStatic, renderActive }: AlienFileBodyProps) => {
    const [step, setStep] = React.useState(0);
    const advance = React.useCallback((index: number) => {
        setStep((current) => (current === index ? current + 1 : current));
    }, []);
    const active = { animated: false };
    const nodes = elements.map((element, index) => {
        if (index < step) {
            return renderStatic(element, index);
        }
        if (index === step) {
            const node = renderActive(element, index, () => advance(index));
            if (node) {
                active.animated = true;
                return <div className="active" key={`active-${index}`}>{node}</div>;
            }
            return renderStatic(element, index);
        }
        return null;
    });
    const activeAnimated = active.animated;
    // elements with nothing to animate are done straight away
    React.useEffect(() => {
        if (step < elements.length && !activeAnimated) {
            advance(step);
        }
    }, [step, elements.length, activeAnimated, advance]);
    return <>{nodes}</>;
};

// Supported terminal interface skins. "classic" is the original Phosphor
// presentation; new skins (e.g. "alien") can be added here and gated behind
// the `config.terminalType` script setting without touching classic behavior.
type TerminalType = "classic" | "alien";

interface AlienChromeConfig {
    title: string; // header title (per-screen headerTitle, else config.alien.title)
}

enum DialogType {
    Unknown = 0,
    Alert, // simple message box
    Confirm, // yes/no box; currently unsupported
    Dialog, // has arbitrary content; currently unsupported
}

interface Dialog {
    id: string;
    type: DialogType;

    [key: string]: any; // arbitrary members
}

enum ScreenType {
    Unknown = 0,
    Screen,
    Static,
    FileSystem, // renders the alien folder/file-browser view for this screen
}

enum ScreenDataType {
    Unknown = 0,
    Text,
    Link,
    Bitmap,
    Prompt,
    Login,
    Toggle,
    List,
    ReportComposer,
    ReportList,
    MainframeGame,
    Href,
    Dropdown,
    Table,
    Button, // like a link, but always changes screen (even inside a file system)
}

enum ScreenDataState {
    Unloaded = 0,
    Ready,
    Active,
    Done,
}

interface ScreenData {
    id: string;
    type: ScreenDataType;
    state: ScreenDataState;

    [key: string]: any; // arbitrary members
}

interface ScreenOnDone {
    target: string;
    delayMs?: number;
}

interface Screen {
    id: string;
    type: ScreenType;
    content: ScreenData[];
    onDone?: ScreenOnDone;
    defaultTextSpeed?: number;
    defaultFontSize?: number; // % of the normal size, for everything on the screen
    layout?: string; // alien skin: "folders" renders a two-pane master/detail view
    title?: string;  // alien skin: subject shown in the detail title bar when previewed
    headerTitle?: string; // alien skin: text shown in the header bar for this screen
}

enum AppStatus {
    Unset = 0,
    Ready,
    Active,
    Done,
}

interface PersistedSession {
    activeScreenId: string;
    screenHistory: string[];
    updatedAt: number;
}

interface ShipLogEntry {
    id: string;
    createdAt: string;
    text: string;
}

interface UserReport {
    id: string;
    title: string;
    lines: string[];
    createdAt: string;
    composerId: string;
}

const USER_REPORT_SCREEN_PREFIX = "userReport:";
const DEFAULT_REPORT_COMPOSER_ID = "default";

// Maps an element's optional `align` property to a text-align utility class.
// "left" is the default, so it needs no class.
const getTextAlignClassName = (align: any): string => {
    switch (align) {
        case "center":
            return "text-align-center";
        case "right":
            return "text-align-right";
        case "justify":
            return "text-align-justify";
        default:
            return "";
    }
};

interface PhosphorProps {
    json: any;
    defaultTextSpeed?: number;
    soundEnabled?: boolean;
    onScreenChanged?: (screenId: string) => void;
    onMainframePhaseChange?: (phase: MainframePhase) => void;
    shutdownPhase?: MainframePhase | null;
}

class Phosphor extends Component<PhosphorProps, AppState> {
    private _containerRef: React.RefObject<HTMLElement>;
    private _lineheight: number = null;
    private _colwidth: number = null;
    private _ambientAudio: HTMLAudioElement = null;
    private _powerOnAudio: HTMLAudioElement = null;
    private _powerOffAudio: HTMLAudioElement = null;
    private _charSinglePool: HTMLAudioElement[] = [];
    private _charEnterPool: HTMLAudioElement[] = [];
    private _charScrollPool: HTMLAudioElement[] = [];
    private _screenHistory: string[] = [];
    private _audioUnlocked = false;
    private _audioAutoplayBlocked = false;
    private _charSingleLastPlayedAt = 0;
    private _scrollLastPlayedAt = 0;
    private _charSingleCooldownMs = 40;
    private _scrollCooldownMs = 120;
    private _screenDoneTimerId: number = null;
    private _script: TerminalScript = null;
    private _scriptState: Record<string, any> = {};
    private _shipLogs: ShipLogEntry[] = [];
    private _userReports: UserReport[] = [];
    private _sessionStorageKey: string;
    private _shipLogStorageKey: string;
    private _userReportStorageKey: string;
    private _shutdownTimerId: number = null;
    private _terminalType: TerminalType = "classic";
    private _alienMenuIds: string[] = []; // ids of navigable links on the active screen, in order

    constructor(props: PhosphorProps) {
        super(props);

        const slug = ((props.json?.config?.script || props.json?.config?.name || "default") as string)
            .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
        this._sessionStorageKey    = `phosphor:session:${slug}:v1`;
        this._shipLogStorageKey    = `phosphor:ship-logs:${slug}:v1`;
        this._userReportStorageKey = `phosphor:user-reports:${slug}:v1`;

        this._containerRef = React.createRef<HTMLElement>();
        this._script = getTerminalScript(props.json?.config?.script);
        this._terminalType = this._resolveTerminalType(props.json?.config);

        this.state = {
            screens: [],
            dialogs: [],
            activeScreenId: null,
            activeElementId: null,
            activeDialogId: null,
            loadingQueue: [],
            status: AppStatus.Unset,
            renderScanlines: true, // TODO: support option to disable this effect
            skipTextAnimation: false,
            shutdownTextStage: 0,
            shutdownFxActive: false,
            alienSelectedIndex: 0,
            alienItemIndex: 0,
            alienColumn: "folders",
            alienOpenScreenId: null,
            alienFolderPath: [],
        };

        this._changeScreen = this._changeScreen.bind(this);
        this._setElementState = this._setElementState.bind(this);
        this._handlePromptCommand = this._handlePromptCommand.bind(this);
        this._handleLoginSubmit = this._handleLoginSubmit.bind(this);
        this._handleTeletypeNewLine = this._handleTeletypeNewLine.bind(this);
        this._handleTeletypeCharDrawn = this._handleTeletypeCharDrawn.bind(this);
        this._handlePromptEnter = this._handlePromptEnter.bind(this);
        this._handleToggleClick = this._handleToggleClick.bind(this);
        this._handleLinkClick = this._handleLinkClick.bind(this);
        this._handleButtonClick = this._handleButtonClick.bind(this);
        this._handleTableLineDrawn = this._handleTableLineDrawn.bind(this);
        this._handleFirstInteraction = this._handleFirstInteraction.bind(this);
        this._handleGlobalKeyDown = this._handleGlobalKeyDown.bind(this);
        this._handleWheel = this._handleWheel.bind(this);
        this._handleVisibilityChange = this._handleVisibilityChange.bind(this);
    }

    public render(): ReactElement {
        const {
            activeScreenId,
            activeDialogId,
            renderScanlines,
            shutdownTextStage,
            shutdownFxActive,
        } = this.state;
        const shutdownPhase = this.props.shutdownPhase || null;
        const isAlien = this._isAlien();
        const rootClassName = ["phosphor", isAlien ? "phosphor--alien" : null]
            .filter(Boolean)
            .join(" ");
        const moduleStyleSheet = this._getModuleStyleSheet();
        const activeScreen = activeScreenId ? this._getScreen(activeScreenId) : null;
        const mainClassName = ["__main__", this._getDefaultFontSizeClassName(activeScreen?.defaultFontSize)]
            .filter(Boolean)
            .join(" ");

        return (
            <div className={rootClassName}>
                {/* font-size and custom color classes used by this module */}
                {moduleStyleSheet && <style>{moduleStyleSheet}</style>}

                {isAlien && this._renderAlienHeader()}

                <section className={mainClassName} ref={this._containerRef}>
                    {activeScreenId && (isAlien ? this._renderAlienBody() : this._renderScreen())}
                </section>

                {activeDialogId && this._renderDialog()}

                {shutdownPhase && this._renderShutdownOverlay(shutdownPhase, shutdownTextStage, shutdownFxActive)}

                {/* scanlines should be the last child */}
                {renderScanlines && <Scanlines />}
            </div>

        );
    }

    private _moduleStyleSheetSource: any = null;
    private _moduleStyleSheet = "";

    // generated once per module json
    private _getModuleStyleSheet(): string {
        if (this._moduleStyleSheetSource !== this.props.json) {
            this._moduleStyleSheetSource = this.props.json;
            this._moduleStyleSheet = buildModuleStyleSheet(this.props.json);
        }
        return this._moduleStyleSheet;
    }

    // a screen's or dialog's defaultFontSize, else the module's
    private _getDefaultFontSizeClassName(ownSize: unknown): string {
        const size = parseFontSize(ownSize) ?? parseFontSize(this.props.json?.config?.defaultFontSize);
        return getFontSizeClassName(size);
    }

    // public react events
    public componentDidMount(): void {
        void this._initializeAudio();
        document.addEventListener("click", this._handleFirstInteraction);
        document.addEventListener("keydown", this._handleFirstInteraction);
        document.addEventListener("keydown", this._handleGlobalKeyDown);
        document.addEventListener("visibilitychange", this._handleVisibilityChange);
        window.addEventListener("wheel", this._handleWheel, { passive: true });

        this._shipLogs = this._readShipLogs();
        this._userReports = this._readUserReports();

        if (this._script && this._script.onMount) {
            this._script.onMount(this._getScriptApi());
        }

        // parse the data & prep the screens
        this._parseScreens();
        this._parseDialogs();
    }

    public componentWillUnmount(): void {
        document.removeEventListener("click", this._handleFirstInteraction);
        document.removeEventListener("keydown", this._handleFirstInteraction);
        document.removeEventListener("keydown", this._handleGlobalKeyDown);
        document.removeEventListener("visibilitychange", this._handleVisibilityChange);
        window.removeEventListener("wheel", this._handleWheel);
        this._clearScreenDoneTimer();
        this._clearShutdownTimer();
        this._teardownAudio();
    }

    public componentDidUpdate(prevProps: PhosphorProps): void {
        if (prevProps.shutdownPhase !== this.props.shutdownPhase) {
            this._syncShutdownSequence(prevProps.shutdownPhase || null, this.props.shutdownPhase || null);
        }

        const wasSoundEnabled = prevProps.soundEnabled !== false;
        const isSoundEnabled = this._isSoundEnabled();
        if (wasSoundEnabled === isSoundEnabled) {
            return;
        }

        if (!isSoundEnabled) {
            this._teardownAudio();
            return;
        }

        void this._playAmbient();
    }

    // private methods
    private _isSoundEnabled(): boolean {
        return this.props.soundEnabled !== false;
    }

    // ---- terminal skin ("terminalType") -----------------------------------

    // Normalize the script's requested interface skin. Anything unrecognized
    // (or missing) falls back to the classic Phosphor presentation.
    private _resolveTerminalType(config: any): TerminalType {
        const raw = (config?.terminalType ?? config?.interface ?? "").toString().trim().toLowerCase();
        return raw === "alien" ? "alien" : "classic";
    }

    // A screen is a "file system" (alien folder browser) when its type is
    // FileSystem (or the legacy `layout: "folders"` property is set).
    private _isFolderScreen(screen: Screen | undefined | null): boolean {
        return !!screen && (screen.type === ScreenType.FileSystem || screen.layout === "folders");
    }

    // The alien skin is active when the script opts in script-wide
    // (`config.terminalType: "alien"`) or when the active screen is a file-system
    // screen — so a single `type: "filesystem"` screen renders as the alien
    // browser (with its chrome) even in an otherwise classic script.
    private _isAlien(): boolean {
        if (this._terminalType === "alien") {
            return true;
        }
        return this._isFolderScreen(this._getScreen(this.state.activeScreenId));
    }

    // Resolve the chrome labels for the alien skin. The header title can be set
    // per-screen (`screen.headerTitle`) or script-wide (`config.alien.title`),
    // falling back to the script name.
    private _getAlienChromeConfig(): AlienChromeConfig {
        const config = this.props.json?.config || {};
        const alien = (config.alien && typeof config.alien === "object") ? config.alien : {};
        const asText = (value: any): string => (typeof value === "string" ? value.trim() : "");

        const activeScreen = this._getScreen(this.state.activeScreenId);
        const title = asText(activeScreen?.headerTitle)
            || asText(alien.title)
            || asText(config.name).toUpperCase()
            || "TERMINAL";

        return { title };
    }

    // The ordered ids of the links the alien menu cursor can move between on the
    // active screen. Only interactive (Done) links participate.
    private _computeAlienMenuIds(): string[] {
        const screen = this._getScreen(this.state.activeScreenId);
        if (!screen || !Array.isArray(screen.content)) {
            return [];
        }

        return screen.content
            .filter((element) => element && (element.type === ScreenDataType.Link || element.type === ScreenDataType.Button))
            .map((element) => element.id);
    }

    // Skip a login on the active screen (Ctrl+Shift+L). Submits the login's first
    // credential through the normal success path, so whatever that credential
    // does (`target` or `action`) happens exactly as if it had been typed.
    private _bypassLogin(): void {
        const screen = this._getScreen(this.state.activeScreenId);
        if (!screen || !Array.isArray(screen.content)) {
            return;
        }

        const login = screen.content.find((element) => {
            return element && element.type === ScreenDataType.Login;
        });
        if (!login || !Array.isArray(login.credentials)) {
            return;
        }

        const credential = login.credentials.find((entry: any) => {
            return entry
                && typeof entry.username === "string"
                && typeof entry.password === "string";
        });
        if (!credential) {
            return;
        }

        void this._playCharEnter(true);
        this._handleLoginSubmit(credential.username, credential.password, login);
    }

    // True when the active screen owns a focusable text input, so the alien
    // menu handler yields Enter/typing to the Prompt/Login instead of hijacking it.
    private _activeScreenHasTextInput(): boolean {
        const screen = this._getScreen(this.state.activeScreenId);
        if (!screen || !Array.isArray(screen.content)) {
            return false;
        }

        return screen.content.some((element) => {
            return element
                && (element.type === ScreenDataType.Prompt || element.type === ScreenDataType.Login);
        });
    }

    private _setAlienSelection(index: number, playSound = false): void {
        const menuLength = this._alienMenuIds.length;
        if (!menuLength) {
            return;
        }

        const clamped = Math.max(0, Math.min(menuLength - 1, index));
        if (clamped === this.state.alienSelectedIndex) {
            return;
        }

        if (playSound) {
            void this._playCharScroll(true);
        }

        this.setState({ alienSelectedIndex: clamped });
    }

    private _activateAlienSelection(shiftKey: boolean): void {
        const menuIds = this._alienMenuIds;
        const selectedId = menuIds[this.state.alienSelectedIndex];
        if (!selectedId) {
            return;
        }

        const screen = this._getScreen(this.state.activeScreenId);
        const element = screen && Array.isArray(screen.content)
            ? screen.content.find((item) => item.id === selectedId)
            : null;
        if (!element || element.target === undefined) {
            return;
        }

        this._handleLinkClick(element.target, shiftKey);
    }

    private _handleAlienKeyDown(e: KeyboardEvent): void {
        // don't fight text entry, dialogs, or in-progress teletype reveals
        if (this.state.activeDialogId) {
            return;
        }
        if (this.state.status !== AppStatus.Done) {
            return;
        }

        const active = document.activeElement;
        const isEditable = active instanceof HTMLElement
            && (active instanceof HTMLInputElement
                || active instanceof HTMLTextAreaElement
                || active instanceof HTMLSelectElement
                || active.isContentEditable);
        if (isEditable) {
            return;
        }

        // Two-column folders view: navigate the focused list, and switch focus
        // between the folder column and the sub-section (item) column.
        if (this._isAlienFolderScreen()) {
            this._handleAlienFolderKey(e);
            return;
        }

        // Menu mode (non-folder alien screens): a single navigable link list.
        this._alienMenuIds = this._computeAlienMenuIds();
        if (!this._alienMenuIds.length) {
            return;
        }

        switch (e.key) {
            case "ArrowDown":
            case "Down":
                e.preventDefault();
                this._setAlienSelection(this.state.alienSelectedIndex + 1, true);
                break;

            case "ArrowUp":
            case "Up":
                e.preventDefault();
                this._setAlienSelection(this.state.alienSelectedIndex - 1, true);
                break;

            case "Home":
                e.preventDefault();
                this._setAlienSelection(0, true);
                break;

            case "End":
                e.preventDefault();
                this._setAlienSelection(this._alienMenuIds.length - 1, true);
                break;

            case "Enter":
                // a Prompt/Login on-screen owns Enter for command submission
                if (this._activeScreenHasTextInput()) {
                    return;
                }
                e.preventDefault();
                this._activateAlienSelection(isAltActionEvent(e));
                break;

            default:
                break;
        }
    }

    private _handleAlienFolderKey(e: KeyboardEvent): void {
        const folders = this._getAlienFolders();
        if (!folders.length) {
            return;
        }

        // When the open file has a prompt/login, Enter and Backspace belong to it
        // (arrows still move between folders and files).
        if ((e.key === "Enter" || e.key === "Backspace") && isTerminalInputActive()) {
            return;
        }

        const folderIndex = Math.max(0, Math.min(folders.length - 1, this.state.alienSelectedIndex));
        const items = this._getCurrentAlienItems(folders, folderIndex);
        const itemIndex = Math.max(0, Math.min(items.length - 1, this.state.alienItemIndex));
        const column = this.state.alienColumn;

        switch (e.key) {
            case "ArrowDown":
            case "Down":
                e.preventDefault();
                if (column === "items") {
                    this._selectAlienItem(this.state.alienItemIndex + 1, true);
                } else {
                    this._selectAlienFolder(folderIndex + 1, true);
                }
                break;

            case "ArrowUp":
            case "Up":
                e.preventDefault();
                if (column === "items") {
                    this._selectAlienItem(this.state.alienItemIndex - 1, true);
                } else {
                    this._selectAlienFolder(folderIndex - 1, true);
                }
                break;

            case "ArrowRight":
            case "Right":
            case "Tab":
                e.preventDefault();
                if (column === "folders" && items.length) {
                    this._setAlienColumn("items");
                } else if (column === "items" && items[itemIndex] && items[itemIndex].folder) {
                    this._activateAlienItem(itemIndex);
                }
                break;

            case "Enter":
                // activate the highlighted entry: a button navigates/acts, a
                // content folder opens its sub-section list, a content item selects
                e.preventDefault();
                if (column === "items") {
                    this._activateAlienItem(itemIndex, isAltActionEvent(e));
                } else if (this._isAlienButton(folders[folderIndex])) {
                    this._activateAlienFolder(folderIndex, isAltActionEvent(e));
                } else if (items.length) {
                    this._setAlienColumn("items");
                }
                break;

            case "ArrowLeft":
            case "Left":
                e.preventDefault();
                if (column === "items" && !this._leaveAlienSubfolder()) {
                    this._setAlienColumn("folders");
                }
                break;

            case "Backspace":
            case "Escape":
                // up out of a subfolder, then from the file list back to the
                // folders; leaving the terminal is author-driven (a LOG OUT button)
                if (column === "items") {
                    e.preventDefault();
                    if (!this._leaveAlienSubfolder()) {
                        this._setAlienColumn("folders");
                    }
                }
                break;

            case "Home":
                e.preventDefault();
                if (column === "items") {
                    this._selectAlienItem(0, true);
                } else {
                    this._selectAlienFolder(0, true);
                }
                break;

            case "End":
                e.preventDefault();
                if (column === "items") {
                    this._selectAlienItem(items.length - 1, true);
                } else {
                    this._selectAlienFolder(folders.length - 1, true);
                }
                break;

            default:
                break;
        }
    }

    // Is the active screen an alien folder/file-system view?
    private _isAlienFolderScreen(): boolean {
        return this._isFolderScreen(this._getScreen(this.state.activeScreenId));
    }

    // Resolve the screen a folder link points at (string target, or the first
    // link-type entry of a LinkTarget[] array).
    private _resolveLinkTargetScreen(element: any): Screen | null {
        if (!element) {
            return null;
        }

        let targetId: string | null = null;
        if (typeof element.target === "string") {
            targetId = element.target;
        } else if (Array.isArray(element.target)) {
            const entry = element.target.find((item: any) => {
                return item && (item.type === "link" || item.type === undefined) && typeof item.target === "string";
            });
            targetId = entry ? entry.target : null;
        }

        return targetId ? (this._getScreen(targetId) || null) : null;
    }

    // The interactive links (folders) of the active alien folders screen.
    private _getAlienFolders(): any[] {
        const screen = this._getScreen(this.state.activeScreenId);
        if (!screen || !Array.isArray(screen.content)) {
            return [];
        }
        return screen.content.filter((element) => this._isLinkLike(element));
    }

    // links and buttons: the entries of a file-system folder or file list
    private _isLinkLike(element: any): boolean {
        return !!element && (element.type === ScreenDataType.Link || element.type === ScreenDataType.Button);
    }

    // A folder or sub-section is a "button" (it navigates / runs an action when
    // activated, like a classic link) rather than opening content, when its
    // target uses the array LinkTarget form, e.g. [{ "type": "action", ... }].
    private _isAlienButton(element: any): boolean {
        return !!element && (Array.isArray(element.target) || element.type === ScreenDataType.Button);
    }

    // The list of sub-sections shown top-right for a selected folder. Each item
    // is either a content page (opens in the body) or a button (`link` set, no
    // content). A button folder has no sub-sections.
    private _getAlienItems(folderElement: any): AlienItem[] {
        if (this._isAlienButton(folderElement)) {
            return [];
        }

        const target = this._resolveLinkTargetScreen(folderElement);
        if (!target) {
            return [];
        }

        return this._getAlienItemsForScreen(target, this._stripFolderLabel(folderElement?.text || ""));
    }

    // The file list for a folder's target screen: each link is a file, a
    // subfolder (a link to another "filesystem" screen) or a button.
    private _getAlienItemsForScreen(target: Screen, folderLabel: string): AlienItem[] {
        const content = Array.isArray(target.content) ? target.content : [];
        // Links that navigate back to the current file-system screen are dropped
        // — on converted modules those are just "< BACK" buttons and shouldn't
        // appear as files.
        const links = content.filter((element) => {
            return this._isLinkLike(element)
                && !this._isBackToCurrentLink(element);
        });

        // No sub-links: the whole target screen is a single leaf "file".
        if (!links.length) {
            const label = (typeof target.title === "string" && target.title.trim().length)
                ? target.title
                : folderLabel;
            return [{ label, content: target, link: null, folder: null }];
        }

        const items: AlienItem[] = links.map((link) => {
            const folder = this._getAlienSubfolder(link);
            return {
                label: this._stripFolderLabel(link.text || ""),
                content: this._isAlienButton(link) || folder ? null : this._resolveLinkTargetScreen(link),
                link,
                folder,
            };
        });

        // If the target screen also carries non-link information (text, images,
        // etc.), surface it as a leading "file" named after the folder so nothing
        // is hidden — this makes converting an old text+links screen into a file
        // system trivial (the prose becomes a readable file alongside the links).
        const nonLinkContent = content.filter((element) => element && !this._isLinkLike(element));
        const hasInfo = nonLinkContent.some((element) => {
            return element.type === ScreenDataType.Text
                && typeof element.text === "string"
                && element.text.trim().length > 0;
        });

        if (hasInfo) {
            const infoLabel = folderLabel
                || (typeof target.title === "string" ? target.title : "")
                || "INFO";
            const infoScreen = {
                id: `${target.id}:__info__`,
                type: ScreenType.Static,
                content: nonLinkContent,
            } as Screen;
            items.unshift({ label: infoLabel, content: infoScreen, link: null, folder: null });
        }

        return items;
    }

    // A plain link to another file-system screen opens it as a subfolder.
    private _getAlienSubfolder(link: any): Screen | null {
        if (!link || this._isAlienButton(link)) {
            return null;
        }
        const screen = this._resolveLinkTargetScreen(link);
        return screen && this._isFolderScreen(screen) && screen.id !== this.state.activeScreenId ? screen : null;
    }

    // The file list shown top right: the selected folder's, or the innermost
    // open subfolder's.
    private _getCurrentAlienItems(
        folders: any[] = this._getAlienFolders(),
        folderIndex: number = this.state.alienSelectedIndex,
        path: AlienPathEntry[] = this.state.alienFolderPath,
    ): AlienItem[] {
        if (path.length) {
            const entry = path[path.length - 1];
            const screen = this._getScreen(entry.id);
            if (screen) {
                return this._getAlienItemsForScreen(screen, entry.label);
            }
        }
        const folder = folders[Math.max(0, Math.min(folders.length - 1, folderIndex))];
        return folder ? this._getAlienItems(folder) : [];
    }

    // Does a link (string or array target) point at this screen?
    private _linkTargetsScreen(link: any, screenId: string): boolean {
        if (!link) {
            return false;
        }
        if (typeof link.target === "string") {
            return link.target === screenId;
        }
        return Array.isArray(link.target) && link.target.some((entry: any) => entry && entry.target === screenId);
    }

    // Open a "filesystem" screen as a subfolder of the list being shown. A
    // folder already on the path (or the file system itself) goes back up to it.
    private _enterAlienSubfolder(screen: Screen, label?: string): boolean {
        if (!this._isAlienFolderScreen()) {
            return false;
        }
        const path = this.state.alienFolderPath;
        if (screen.id === this.state.activeScreenId) {
            this.setState({ alienFolderPath: [], alienColumn: "folders", alienOpenScreenId: null });
            return true;
        }
        const existing = path.findIndex((entry) => entry.id === screen.id);
        if (existing >= 0) {
            this.setState({ alienFolderPath: path.slice(0, existing + 1), alienItemIndex: 0, alienColumn: "items", alienOpenScreenId: null });
            return true;
        }
        const title = typeof screen.title === "string" && screen.title.trim().length ? screen.title.trim() : "";
        const nextLabel = title || this._stripFolderLabel(label || "") || screen.id.toUpperCase();
        void this._playCharScroll(true);
        this.setState({
            alienFolderPath: [...path, { id: screen.id, label: nextLabel }],
            alienItemIndex: 0,
            alienColumn: "items",
            alienOpenScreenId: null,
        });
        return true;
    }

    // Back up one subfolder, highlighting the folder we came out of.
    private _leaveAlienSubfolder(): boolean {
        const path = this.state.alienFolderPath;
        if (!path.length) {
            return false;
        }
        const left = path[path.length - 1];
        const parentPath = path.slice(0, -1);
        const parentItems = this._getCurrentAlienItems(undefined, undefined, parentPath);
        const index = parentItems.findIndex((item) => (item.folder && item.folder.id === left.id) || this._linkTargetsScreen(item.link, left.id));
        void this._playCharScroll(true);
        this.setState({
            alienFolderPath: parentPath,
            alienItemIndex: Math.max(0, index),
            alienColumn: "items",
            alienOpenScreenId: null,
        });
        return true;
    }

    // What a highlighted subfolder shows in the body: its contents.
    private _getAlienFolderListing(item: AlienItem): Screen | null {
        if (!item.folder) {
            return null;
        }
        const folder = item.folder;
        const entries = this._getAlienItemsForScreen(folder, item.label);
        const line = (key: string, text: string, className?: string): any => ({
            id: `${folder.id}:__listing__:${key}`,
            type: ScreenDataType.Text,
            text,
            className,
            state: ScreenDataState.Ready,
        });
        return {
            id: `${folder.id}:__listing__`,
            type: ScreenType.Static,
            content: [
                line("title", `${item.label}/`, "system"),
                line("gap", ""),
                ...entries.map((entry, index) => line(String(index), `  ${entry.label}${entry.folder ? "/" : ""}`)),
                line("gap2", ""),
                line("hint", "ENTER or click to open.", "small"),
            ],
        } as Screen;
    }

    // A link is "back to the current screen" when it targets the active
    // file-system screen (a "< BACK" button on a converted module).
    private _isBackToCurrentLink(element: any): boolean {
        if (!element || element.type !== ScreenDataType.Link) {
            return false;
        }
        const target = this._resolveLinkTargetScreen(element);
        return !!target && !!this.state.activeScreenId && target.id === this.state.activeScreenId;
    }

    // A file's content is rendered in the body pane with the real element
    // components (AlienFileBody types it out, then these finished versions stay),
    // so it supports everything a classic screen does: class names, markdown,
    // images and interactive elements.
    private _renderAlienActiveElement(element: any, key: number, screen: Screen, onDone: () => void): ReactElement | null {
        if (!element) {
            return null;
        }
        const autocomplete = this.state.skipTextAnimation;
        const teletype = (text: string, className: string | undefined, markdown = false) => (
            <Teletype
                key={key}
                text={text || ""}
                markdown={markdown}
                onComplete={onDone}
                onNewLine={this._handleTeletypeNewLine}
                onCharDrawn={this._handleTeletypeCharDrawn}
                autocomplete={autocomplete}
                className={className}
                speed={this._getResolvedTextSpeed(element, screen)}
            />
        );

        switch (element.type) {
            case ScreenDataType.Text:
                return teletype(element.text, element.className, true);
            case ScreenDataType.Link:
                return this._isBackToCurrentLink(element) ? null : teletype(element.text, element.className);
            case ScreenDataType.Button:
                return teletype(element.text, [element.className, "__button__"].filter(Boolean).join(" "));
            case ScreenDataType.Prompt:
                return teletype(element.prompt, element.className);
            case ScreenDataType.Login:
                return teletype(element.usernamePrompt, element.className);
            case ScreenDataType.Toggle:
            case ScreenDataType.List:
            case ScreenDataType.Dropdown:
                return teletype(this._getCyclerText(element.states), this._getCyclerClassName(element.className, element.states));
            case ScreenDataType.Table:
                return (
                    <DataTable
                        key={key}
                        {...this._getTableProps(element)}
                        printing={true}
                        speed={typeof element.speed === "number" ? element.speed : undefined}
                        autocomplete={autocomplete}
                        onComplete={onDone}
                        onLineDrawn={this._handleTableLineDrawn}
                    />
                );
            case ScreenDataType.Bitmap:
                return (
                    <Bitmap
                        key={key}
                        className={element.className || ""}
                        src={element.src}
                        alt={element.alt}
                        animated={element.animated}
                        scale={element.scale}
                        fillWidth={element.fillWidth}
                        background={element.background}
                        autocomplete={autocomplete}
                        onComplete={onDone}
                    />
                );
            default:
                return null;
        }
    }

    private _renderAlienFileElement(element: any, key: number): ReactElement | null {
        if (!element) {
            return null;
        }

        const className = element.className || "";

        switch (element.type) {
            case ScreenDataType.Text: {
                // \0 keeps intentionally-blank lines from collapsing
                const text = (typeof element.text === "string" && element.text.length) ? element.text : "\0";
                return <Text key={key} className={className} text={text} />;
            }

            case ScreenDataType.Link:
                // hide "< BACK to this screen" links in file content too
                if (this._isBackToCurrentLink(element)) {
                    return null;
                }
                return (
                    <Link
                        key={key}
                        text={element.text}
                        target={element.target}
                        className={className}
                        onClick={this._handleLinkClick}
                    />
                );

            case ScreenDataType.Button:
                return (
                    <Link
                        key={key}
                        text={element.text}
                        target={element.target}
                        className={[className, "__button__"].filter(Boolean).join(" ")}
                        onClick={this._handleButtonClick}
                    />
                );

            case ScreenDataType.Bitmap:
                return (
                    <Bitmap
                        key={key}
                        className={className}
                        src={element.src}
                        alt={element.alt}
                        animated={element.animated}
                        scale={element.scale}
                        fillWidth={element.fillWidth}
                        background={element.background}
                        autocomplete={true}
                        onComplete={() => undefined}
                    />
                );

            case ScreenDataType.Prompt:
                return (
                    <Prompt
                        key={key}
                        className={className}
                        prompt={element.prompt}
                        commands={element.commands}
                        allowFreeInput={element.allowFreeInput}
                        caseSensitive={element.caseSensitive}
                        cursor={element.cursor}
                        inputAction={element.inputAction}
                        onCommand={this._handlePromptCommand}
                        onEnter={this._handlePromptEnter}
                    />
                );

            case ScreenDataType.Login: {
                const handleSubmit = (username: string, password: string) => {
                    this._handleLoginSubmit(username, password, element);
                };
                return (
                    <LoginPrompt
                        key={key}
                        className={className}
                        usernamePrompt={element.usernamePrompt}
                        passwordPrompt={element.passwordPrompt}
                        usernameCaseSensitive={element.usernameCaseSensitive}
                        hideUsername={element.hideUsername}
                        passwordCaseSensitive={element.passwordCaseSensitive}
                        hidePassword={element.hidePassword}
                        onSubmit={handleSubmit}
                        onEnter={this._handlePromptEnter}
                    />
                );
            }

            case ScreenDataType.Toggle:
                return <Toggle key={key} className={className} states={element.states} onClick={this._handleToggleClick} />;

            case ScreenDataType.List:
                return <List key={key} className={className} states={element.states} onClick={this._handleToggleClick} />;

            case ScreenDataType.Dropdown:
                return <Dropdown key={key} className={className} states={element.states} onClick={this._handleToggleClick} />;

            case ScreenDataType.Table:
                return <DataTable key={key} {...this._getTableProps(element)} onRowSelect={this._handleLinkClick} />;

            default:
                return null;
        }
    }

    // Select a folder (left column). Resets the item selection to the first
    // sub-section and re-types the body.
    private _selectAlienFolder(index: number, playSound = false): void {
        const folders = this._getAlienFolders();
        if (!folders.length) {
            return;
        }

        const clamped = Math.max(0, Math.min(folders.length - 1, index));
        if (clamped === this.state.alienSelectedIndex && this.state.alienColumn === "folders" && !this.state.alienOpenScreenId) {
            return;
        }

        if (playSound) {
            void this._playCharScroll(true);
        }

        this.setState({
            alienSelectedIndex: clamped,
            alienItemIndex: 0,
            alienColumn: "folders",
            alienOpenScreenId: null,
            alienFolderPath: [],
        });
    }

    // Inside a file-system screen, a plain (string) link opens its target as a
    // file instead of leaving the browser: a screen that is one of the listed
    // files gets selected; any other classic screen opens in the body (e.g. a
    // roster table row -> that person's record). Returns false when the link
    // should navigate normally (not in a file system, or the target is another
    // file-system screen). Array-form link targets always navigate.
    private _openAlienFile(targetId: string): boolean {
        if (!this._isAlienFolderScreen()) {
            return false;
        }

        const target = this._getScreen(targetId);
        // another file-system screen opens as a subfolder
        if (target && this._isFolderScreen(target)) {
            const fromList = this._getCurrentAlienItems().find((item) => item.folder && item.folder.id === targetId);
            return this._enterAlienSubfolder(target, fromList ? fromList.label : undefined);
        }

        // a file in the list being shown
        const current = this._getCurrentAlienItems();
        const currentIndex = current.findIndex((item) => !!item.content && item.content.id === targetId);
        if (currentIndex >= 0) {
            this.setState({ alienItemIndex: currentIndex, alienColumn: "items", alienOpenScreenId: null });
            return true;
        }

        const folders = this._getAlienFolders();
        for (let folderIndex = 0; folderIndex < folders.length; folderIndex++) {
            const items = this._getAlienItems(folders[folderIndex]);
            const itemIndex = items.findIndex((item) => !!item.content && item.content.id === targetId);
            if (itemIndex >= 0) {
                this.setState({
                    alienSelectedIndex: folderIndex,
                    alienItemIndex: itemIndex,
                    alienColumn: "items",
                    alienOpenScreenId: null,
                    alienFolderPath: [],
                });
                return true;
            }
        }

        if (!target) {
            return false;
        }
        this.setState({ alienOpenScreenId: targetId });
        return true;
    }

    // Select an item (top-right list). Re-types the body with that item's content.
    private _selectAlienItem(index: number, playSound = false): void {
        const folders = this._getAlienFolders();
        const items = this._getCurrentAlienItems(folders);
        if (!items.length) {
            return;
        }

        const clamped = Math.max(0, Math.min(items.length - 1, index));
        if (clamped === this.state.alienItemIndex && this.state.alienColumn === "items" && !this.state.alienOpenScreenId) {
            return;
        }

        if (playSound) {
            void this._playCharScroll(true);
        }

        this.setState({
            alienItemIndex: clamped,
            alienColumn: "items",
            alienOpenScreenId: null,
        });
    }

    // Move keyboard focus between the folder column and the item column.
    private _setAlienColumn(column: "folders" | "items"): void {
        if (column === "items") {
            const folders = this._getAlienFolders();
            const items = this._getCurrentAlienItems(folders);
            if (!items.length) {
                return;
            }
        }

        if (this.state.alienColumn === column) {
            return;
        }

        void this._playCharScroll(true);
        this.setState({ alienColumn: column });
    }

    // Activate a folder: a button navigates/acts; a content folder selects.
    // shiftKey picks the shiftKey variant of a button's target, like a classic link.
    private _activateAlienFolder(index: number, shiftKey = false): void {
        const folders = this._getAlienFolders();
        const folder = folders[index];
        if (!folder) {
            return;
        }

        if (this._isAlienButton(folder)) {
            this._handleLinkClick(folder.target, shiftKey, false);
            return;
        }

        this._selectAlienFolder(index);
    }

    // Activate a sub-section: a button navigates/acts; a content item selects.
    private _activateAlienItem(index: number, shiftKey = false): void {
        const folders = this._getAlienFolders();
        const items = this._getCurrentAlienItems(folders);
        const item = items[index];
        if (!item) {
            return;
        }

        if (item.folder) {
            this._enterAlienSubfolder(item.folder, item.label);
            return;
        }

        if (item.link && item.link.type === ScreenDataType.Button) {
            this._handleButtonClick(item.link.target, shiftKey);
            return;
        }

        if (item.link && this._isAlienButton(item.link)) {
            // a button whose (shift) target is a screen, e.g. an [A] item the
            // Warden unlocks with Shift, opens it right here instead of leaving
            const picked = this._pickLinkTarget(item.link.target, shiftKey);
            const screen = picked && picked.type === "link" && typeof picked.target === "string"
                ? this._getScreen(picked.target)
                : null;
            if (screen) {
                void this._playCharEnter(true);
                if (this._isFolderScreen(screen)) {
                    this._enterAlienSubfolder(screen, item.label);
                } else {
                    this.setState({ alienItemIndex: index, alienColumn: "items", alienOpenScreenId: screen.id });
                }
                return;
            }
            this._handleLinkClick(item.link.target, shiftKey);
            return;
        }

        this._selectAlienItem(index);
    }

    private _stripFolderLabel(text: string): string {
        return text.replace(/^[>►▶\s]+/, "").trim();
    }

    private _renderAlienHeader(): ReactElement {
        const chrome = this._getAlienChromeConfig();
        // Solid title bar (bright fill, dark text): the (customizable) title and a
        // small square indicator. Rendered beneath the CRT scanlines/vignette.
        return (
            <div className="phosphor-alien__chrome phosphor-alien__header">
                <span className="phosphor-alien__header-title">{chrome.title}</span>
                <span className="phosphor-alien__header-square" />
            </div>
        );
    }

    // Chooses the two-pane "folders" view or the normal teletype flow, inside
    // the alien chrome, based on the active screen's layout.
    private _renderAlienBody(): ReactElement | (ReactElement | null)[] | null {
        const screen = this._getScreen(this.state.activeScreenId);
        if (this._isFolderScreen(screen)) {
            return this._renderAlienFolders(screen);
        }

        return this._renderScreen();
    }

    // The three-region folder view (no screen transitions): folder tabs on the
    // left, the selected folder's sub-sections listed top-right, and the
    // selected sub-section's content typed into the body below.
    private _renderAlienFolders(screen: Screen): ReactElement {
        const folders = (screen.content || []).filter((element) => this._isLinkLike(element));
        // keep the shared selection order in sync for keyboard handlers
        this._alienMenuIds = folders.map((folder) => folder.id);

        const folderIndex = Math.max(0, Math.min(folders.length - 1, this.state.alienSelectedIndex));
        const selectedFolder = folders[folderIndex] || null;
        const items = this._getCurrentAlienItems(folders, folderIndex);
        const path = this.state.alienFolderPath;
        const itemIndex = Math.max(0, Math.min(items.length - 1, this.state.alienItemIndex));
        const selectedItem = items[itemIndex] || null;
        const openScreen = this.state.alienOpenScreenId ? (this._getScreen(this.state.alienOpenScreenId) || null) : null;
        const bodyScreen = openScreen || (selectedItem ? (selectedItem.content || this._getAlienFolderListing(selectedItem)) : null);
        const bodyKey = bodyScreen
            ? `body:${bodyScreen.id}`
            : `empty:${folderIndex}:${itemIndex}`;
        const foldersFocused = this.state.alienColumn === "folders";

        return (
            <div className="phosphor-alien__workspace">
                <div className={["phosphor-alien__folders", foldersFocused ? "is-focused" : null].filter(Boolean).join(" ")}>
                    <div className="phosphor-alien__folders-label">FOLDERS</div>
                    {folders.map((folder, index) => {
                        const className = [
                            "phosphor-alien__folder",
                            index === folderIndex ? "is-selected" : null,
                            this._isAlienButton(folder) ? "is-button" : null,
                            folder.className || null,
                        ].filter(Boolean).join(" ");
                        return (
                            <div
                                key={folder.id}
                                className={className}
                                onClick={(event) => this._activateAlienFolder(index, isAltActionEvent(event))}
                            >
                                <span className="phosphor-alien__folder-label">
                                    {this._stripFolderLabel(folder.text || "")}
                                </span>
                            </div>
                        );
                    })}
                </div>

                <div className="phosphor-alien__detail">
                    <div
                        className={["phosphor-alien__items", !foldersFocused ? "is-focused" : null].filter(Boolean).join(" ")}
                        key={`items:${folderIndex}:${path.map((entry) => entry.id).join("/")}`}
                    >
                        {path.length > 0 && (
                            <div
                                className="phosphor-alien__path"
                                title="Back (Backspace)"
                                onClick={() => this._leaveAlienSubfolder()}
                            >
                                <span className="phosphor-alien__path-up" aria-hidden="true">{"\u25C4"}</span>
                                <span className="phosphor-alien__path-label">
                                    {[this._stripFolderLabel(selectedFolder?.text || ""), ...path.map((entry) => entry.label)].filter(Boolean).join(" / ")}
                                </span>
                            </div>
                        )}
                        {items.map((item, index) => {
                            const className = [
                                "phosphor-alien__item",
                                index === itemIndex ? "is-selected" : null,
                                item.link && this._isAlienButton(item.link) ? "is-button" : null,
                                item.folder ? "is-folder" : null,
                            ].filter(Boolean).join(" ");
                            return (
                                <div
                                    key={index}
                                    className={className}
                                    onClick={(event) => this._activateAlienItem(index, isAltActionEvent(event))}
                                >
                                    {item.label}
                                    {item.folder && <span className="phosphor-alien__item-dir" aria-hidden="true">/</span>}
                                </div>
                            );
                        })}
                    </div>

                    <div
                        className={["phosphor-alien__detail-body", bodyScreen && parseFontSize(bodyScreen.defaultFontSize) !== undefined ? getFontSizeClassName(bodyScreen.defaultFontSize) : null].filter(Boolean).join(" ")}
                        key={bodyKey}
                    >
                        {bodyScreen && Array.isArray(bodyScreen.content) && (
                            <AlienFileBody
                                elements={bodyScreen.content}
                                renderStatic={(element, index) => this._renderAlienFileElement(element, index)}
                                renderActive={(element, index, onDone) => this._renderAlienActiveElement(element, index, bodyScreen, onDone)}
                            />
                        )}
                    </div>
                </div>
            </div>
        );
    }

    private _clearShutdownTimer(): void {
        if (this._shutdownTimerId !== null) {
            window.clearTimeout(this._shutdownTimerId);
            this._shutdownTimerId = null;
        }
    }

    private _scheduleShutdownStage(stage: 0 | 1 | 2 | 3 | 4 | 5, delayMs: number): void {
        this._clearShutdownTimer();
        this._shutdownTimerId = window.setTimeout(() => {
            this._shutdownTimerId = null;
            if (stage === 5) {
                void this._playPowerOff();
            }
            this.setState({ shutdownTextStage: stage });
        }, delayMs);
    }

    private _syncShutdownSequence(_prevPhase: MainframePhase | null, nextPhase: MainframePhase | null): void {
        if (nextPhase === "glitch") {
            this._clearShutdownTimer();
            this.setState({ shutdownTextStage: 0, shutdownFxActive: false }, () => {
                this._shutdownTimerId = window.setTimeout(() => {
                    this._shutdownTimerId = null;
                    if (this.props.shutdownPhase === "glitch") {
                        this.setState({ shutdownFxActive: true });
                    }
                }, 4000);
            });
            return;
        }

        if (nextPhase === "shutdown") {
            void this._playPowerOn();
        }

        if (nextPhase !== "epilogue") {
            this._clearShutdownTimer();
            if (this.state.shutdownTextStage !== 0 || this.state.shutdownFxActive) {
                this.setState({ shutdownTextStage: 0, shutdownFxActive: false });
            }
            return;
        }

        this._clearShutdownTimer();
        this.setState({ shutdownTextStage: 1, shutdownFxActive: false });
    }

    private _handleShutdownLineOneComplete(): void {
        if (this.props.shutdownPhase !== "epilogue") {
            return;
        }

        this.setState({ shutdownTextStage: 2 }, () => {
            this._scheduleShutdownStage(3, 5000);
        });
    }

    private _handleShutdownLineTwoComplete(): void {
        if (this.props.shutdownPhase !== "epilogue") {
            return;
        }

        this.setState({ shutdownTextStage: 4 }, () => {
            this._scheduleShutdownStage(5, 5000);
        });
    }

    private _renderShutdownOverlay(
        phase: MainframePhase,
        shutdownTextStage: 0 | 1 | 2 | 3 | 4 | 5,
        shutdownFxActive: boolean
    ): ReactElement | null {
        if (phase === "glitch" && shutdownFxActive) {
            return (
                <div className="phosphor-shutdown-screen phosphor-shutdown-screen--glitch" aria-hidden="true">
                    <div className="phosphor-shutdown-screen__glitch-band phosphor-shutdown-screen__glitch-band--a" />
                    <div className="phosphor-shutdown-screen__glitch-band phosphor-shutdown-screen__glitch-band--b" />
                    <div className="phosphor-shutdown-screen__glitch-noise" />
                </div>
            );
        }

        if (phase === "shutdown") {
            return <div className="phosphor-shutdown-screen phosphor-shutdown-screen--blackout" aria-hidden="true" />;
        }

        if (phase !== "epilogue") {
            return null;
        }

        return (
            <div className="phosphor-shutdown-screen phosphor-shutdown-screen--epilogue">
                <div className="phosphor-shutdown-screen__message">
                    {shutdownTextStage === 1 && (
                        <Teletype
                            key="shutdown-line-1"
                            text="IT HAS BEEN A PLEASURE SERVING ON BOARD THE INCR-SS-ARK."
                            className="phosphor-shutdown-screen__line"
                            speed={28}
                            onComplete={this._handleShutdownLineOneComplete.bind(this)}
                            onNewLine={this._handleTeletypeNewLine}
                            onCharDrawn={this._handleTeletypeCharDrawn}
                        />
                    )}
                    {shutdownTextStage >= 2 && shutdownTextStage <= 4 && (
                        <div className="phosphor-shutdown-screen__line">IT HAS BEEN A PLEASURE SERVING ON BOARD THE INCR-SS-ARK.</div>
                    )}
                    {shutdownTextStage === 3 && (
                        <Teletype
                            key="shutdown-line-2"
                            text="GOOD BYE."
                            className="phosphor-shutdown-screen__line"
                            speed={36}
                            onComplete={this._handleShutdownLineTwoComplete.bind(this)}
                            onNewLine={this._handleTeletypeNewLine}
                            onCharDrawn={this._handleTeletypeCharDrawn}
                        />
                    )}
                    {shutdownTextStage === 4 && (
                        <div className="phosphor-shutdown-screen__line">GOOD BYE.</div>
                    )}
                </div>
            </div>
        );
    }

    private _buildAudio(src: string, volume: number, loop = false): HTMLAudioElement {
        const audio = new Audio();
        audio.preload = this._isSoundEnabled() ? "auto" : "none";
        audio.src = src;
        audio.volume = volume;
        audio.loop = loop;
        return audio;
    }

    private _buildFxPool(srcList: string[], volume: number, voices = 2): HTMLAudioElement[] {
        const pool: HTMLAudioElement[] = [];
        srcList.forEach((src) => {
            for (let i = 0; i < voices; i++) {
                pool.push(this._buildAudio(src, volume));
            }
        });
        return pool;
    }

    private async _initializeAudio(): Promise<void> {
        this._ambientAudio = this._buildAudio(transformerSfx, 0.1, true);
        this._powerOnAudio = this._buildAudio(powerOnSfx, 0.4);
        this._powerOffAudio = this._buildAudio(powerOffSfx, 0.4);
        this._charSinglePool = this._buildFxPool([
            charSingle01Sfx,
            charSingle02Sfx,
            charSingle03Sfx,
            charSingle04Sfx,
            charSingle05Sfx,
            charSingle06Sfx,
        ], 0.1, 2);
        this._charEnterPool = this._buildFxPool([
            charEnter01Sfx,
            charEnter02Sfx,
            charEnter03Sfx,
        ], 0.1, 2);
        this._charScrollPool = this._buildFxPool([
            charScrollSfx,
            charScrollLoopSfx,
        ], 0.1, 2);

        // Try autoplay on load; if blocked, first user interaction will unlock it.
        const powerOnPlayed = await this._playPowerOn();
        if (powerOnPlayed) {
            await this._playAmbient();
        }
    }

    private _teardownAudio(): void {
        if (this._ambientAudio) {
            this._ambientAudio.pause();
            this._ambientAudio.currentTime = 0;
        }

        if (this._powerOnAudio) {
            this._powerOnAudio.pause();
            this._powerOnAudio.currentTime = 0;
        }

        if (this._powerOffAudio) {
            this._powerOffAudio.pause();
            this._powerOffAudio.currentTime = 0;
        }
    }

    private _playAudio(audio: HTMLAudioElement, allowAutoplayBlocked = false): Promise<boolean> {
        if (!audio || !this._isSoundEnabled()) {
            return Promise.resolve(false);
        }

        if (this._audioAutoplayBlocked && !this._audioUnlocked && !allowAutoplayBlocked) {
            return Promise.resolve(false);
        }

        audio.currentTime = 0;
        return audio.play().then(() => {
            this._audioUnlocked = true;
            this._audioAutoplayBlocked = false;
            return true;
        }).catch((error: any): boolean => {
            if (error?.name === "NotAllowedError") {
                this._audioAutoplayBlocked = true;
            }

            return false;
        });
    }

    private _playAudioFromPool(pool: HTMLAudioElement[], allowAutoplayBlocked = false): Promise<boolean> {
        if (!pool.length || !this._isSoundEnabled()) {
            return Promise.resolve(false);
        }

        const available = pool.find((item) => item.paused || item.ended);
        const audio = available || pool[Math.floor(Math.random() * pool.length)];
        return this._playAudio(audio, allowAutoplayBlocked);
    }

    private _playAmbient(allowAutoplayBlocked = false): Promise<boolean> {
        if (!this._ambientAudio || document.hidden || !this._isSoundEnabled()) {
            return Promise.resolve(false);
        }

        if (this._audioAutoplayBlocked && !this._audioUnlocked && !allowAutoplayBlocked) {
            return Promise.resolve(false);
        }

        this._ambientAudio.currentTime = 0;
        return this._ambientAudio.play().then(() => {
            this._audioUnlocked = true;
            this._audioAutoplayBlocked = false;
            return true;
        }).catch((error: any): boolean => {
            if (error?.name === "NotAllowedError") {
                this._audioAutoplayBlocked = true;
            }

            return false;
        });
    }

    private _playPowerOn(allowAutoplayBlocked = false): Promise<boolean> {
        return this._playAudio(this._powerOnAudio, allowAutoplayBlocked);
    }

    private _playPowerOff(allowAutoplayBlocked = false): Promise<boolean> {
        return this._playAudio(this._powerOffAudio, allowAutoplayBlocked);
    }

    private _playCharEnter(allowAutoplayBlocked = false): Promise<boolean> {
        return this._playAudioFromPool(this._charEnterPool, allowAutoplayBlocked);
    }

    private _playCharScroll(allowAutoplayBlocked = false): Promise<boolean> {
        const now = Date.now();
        if (now - this._scrollLastPlayedAt < this._scrollCooldownMs) {
            return Promise.resolve(false);
        }

        this._scrollLastPlayedAt = now;
        return this._playAudioFromPool(this._charScrollPool, allowAutoplayBlocked);
    }

    private _handleFirstInteraction(): void {
        if (!this._isSoundEnabled()) {
            return;
        }

        if (!this._audioUnlocked) {
            void this._playPowerOn(true);
        }

        // Ambient can still be paused even when another SFX already unlocked audio.
        if (this._ambientAudio && this._ambientAudio.paused) {
            void this._playAmbient(true);
        }
    }

    private _handleGlobalKeyDown(e: KeyboardEvent): void {
        // Ctrl+Shift+L skips a login on the active screen. Prompt/LoginPrompt both
        // ignore ctrl-modified keys, so this can never collide with typing.
        if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "l") {
            e.preventDefault();
            this._bypassLogin();
            return;
        }

        const isShiftSpace = e.shiftKey && (e.code === "Space" || e.key === " ");
        if (isShiftSpace) {
            if (e.repeat) {
                return;
            }

            e.preventDefault();

            if (this.state.status !== AppStatus.Active || this.state.skipTextAnimation) {
                return;
            }

            this.setState({
                skipTextAnimation: true,
            });
            return;
        }

        // arrow-key menu navigation for the alien skin (key repeats allowed so
        // holding an arrow key scrolls the selection)
        if (this._isAlien()) {
            this._handleAlienKeyDown(e);
        }
    }

    private _handleWheel(e: WheelEvent): void {
        if (!e.deltaY) {
            return;
        }

        this._handleFirstInteraction();
        void this._playCharScroll(true);
    }

    private _handleVisibilityChange(): void {
        if (!this._ambientAudio) {
            return;
        }

        if (document.hidden || !this._isSoundEnabled()) {
            this._ambientAudio.pause();
            return;
        }

        void this._playAmbient();
    }

    private _handleTeletypeCharDrawn(char: string, index: number): void {
        void index;
        if (!char || !char.trim().length) {
            return;
        }

        const now = Date.now();
        if (now - this._charSingleLastPlayedAt < this._charSingleCooldownMs) {
            return;
        }

        this._charSingleLastPlayedAt = now;
        if (Math.random() < 0.55) {
            this._playAudioFromPool(this._charSinglePool);
        }
    }

    private _handlePromptEnter(): void {
        void this._playCharEnter(true);
    }

    private _handleToggleClick(state?: any, shiftKey?: boolean): void {
        void this._playCharEnter(true);

        if (!state) {
            return;
        }

        if (this._script && this._script.onToggleState) {
            const handled = this._script.onToggleState(state, this._getScriptApi());
            if (handled) {
                return;
            }
        }

        if (state.dialog) {
            if (state.requireShift) {
                // requireShift: no shift = show dialog (no cycle); shift = cycle (no dialog)
                if (!shiftKey) {
                    this._toggleDialog(state.dialog);
                }
            } else {
                // no requireShift: always show dialog (cycle already happened in component)
                this._toggleDialog(state.dialog);
            }
            return;
        }

        if (state.action) {
            this._handleLinkAction(state.action, state.target, {
                source: "toggle",
                state,
            });
            return;
        }

        if (state.target) {
            this._changeScreen(state.target);
        }
    }

    private _getResolvedTextSpeed(element: any, screen?: Screen): number | undefined {
        const elementSpeed = typeof element?.speed === "number" && Number.isFinite(element.speed) && element.speed > 0
            ? element.speed
            : undefined;
        if (elementSpeed !== undefined) {
            return elementSpeed;
        }

        const screenDefaultTextSpeed = typeof screen?.defaultTextSpeed === "number"
            && Number.isFinite(screen.defaultTextSpeed)
            && screen.defaultTextSpeed > 0
            ? screen.defaultTextSpeed
            : undefined;
        if (screenDefaultTextSpeed !== undefined) {
            return screenDefaultTextSpeed;
        }

        const defaultTextSpeed = this.props.defaultTextSpeed;
        if (typeof defaultTextSpeed === "number" && Number.isFinite(defaultTextSpeed) && defaultTextSpeed > 0) {
            return defaultTextSpeed;
        }

        return undefined;
    }

    private _parseScreens(): void {
        const screens = this.props.json.screens.map((element: any) => {
            return this._buildScreen(element);
        });

        if (!screens.length) {
            return;
        }

        this._hydrateShipLogEntries(screens);
        this._hydrateUserReportEntries(screens);
        this._upsertUserReportScreens(screens);

        this.setState({
            screens,
        }, () => {
            const previewStartScreenId = this.props.json?.config?.previewStartScreen;
            if (typeof previewStartScreenId === "string" && previewStartScreenId.length) {
                const previewIndex = screens.findIndex((screen: Screen) => screen.id === previewStartScreenId);
                if (previewIndex >= 0) {
                    this._setActiveScreen(previewIndex);
                    return;
                }
            }

            const persisted = this._readPersistedSession();
            if (persisted && persisted.activeScreenId) {
                this._restoreSessionScreen(persisted);
                return;
            }

            // todo: support config option to set starting screen
            this._setActiveScreen(0);
        });
    }

    private _parseDialogs(): void {
        const dialogs = (this.props.json.dialogs || []).map((element: any) => {
            return this._buildDialog(element);
        });

        if (!dialogs.length) {
            return;
        }

        this.setState({
            dialogs,
        });
    }

    private _buildDialog(src: any): Dialog {
        const id = src.id || null;
        const type = this._getDialogType(src.type);

        // TODO: support other dialog types
        let content: any [] = null;
        if (type === DialogType.Alert) {
            content = src.content;
        }

        return {
            id,
            type,
            content,
            defaultFontSize: parseFontSize(src?.defaultFontSize),
            showActions: src?.showActions === true,
            actions: Array.isArray(src?.actions)
                ? src.actions
                    .filter((action: any) => action && typeof action === "object")
                    .map((action: any) => ({
                        label: typeof action.label === "string" ? action.label : "",
                        target: typeof action.target === "string" ? action.target : undefined,
                    }))
                : undefined,
        };
    }

    private _getDialogType(type: string): DialogType {
        switch (type.toLowerCase()) {
            case "alert":
                return DialogType.Alert;

            case "confirm":
                return DialogType.Confirm;

            case "dialog":
                return DialogType.Dialog;

            default:
                return DialogType.Unknown;
        }
    }

    private _setActiveScreen(index: number): void {
        const { screens, } = this.state;
        const activeScreen = screens[index].id
        this.setState({
            activeScreenId: activeScreen,
            alienSelectedIndex: 0,
            alienItemIndex: 0,
            alienColumn: "folders",
            alienOpenScreenId: null,
            alienFolderPath: [],
        }, () => {
            this._activateScreen();
            this._notifyScriptScreenChanged(activeScreen);
        });
    }

    private _restoreSessionScreen(session: PersistedSession): void {
        const { screens } = this.state;
        const restoredScreen = screens.find((screen) => screen.id === session.activeScreenId);

        if (!restoredScreen) {
            this._setActiveScreen(0);
            return;
        }

        const validHistory = (session.screenHistory || []).filter((screenId) => {
            return screens.some((screen) => screen.id === screenId);
        });

        this._screenHistory = validHistory;
        restoredScreen.content.forEach((element) => {
            element.state = ScreenDataState.Done;
        });

        this.setState({
            activeScreenId: restoredScreen.id,
            activeElementId: null,
            status: AppStatus.Done,
            skipTextAnimation: false,
            alienSelectedIndex: 0,
            alienItemIndex: 0,
            alienColumn: "folders",
            alienOpenScreenId: null,
            alienFolderPath: [],
        }, () => {
            this._notifyScriptScreenChanged(restoredScreen.id);

            if (restoredScreen.onDone && restoredScreen.onDone.target) {
                this._handleScreenDone(restoredScreen.id);
                return;
            }

            this._persistSession();
        });
    }

    private _readPersistedSession(): PersistedSession | null {
        if (!this._isStorageAvailable()) {
            return null;
        }

        try {
            const raw = window.localStorage.getItem(this._sessionStorageKey);
            if (!raw) {
                return null;
            }

            const parsed = JSON.parse(raw) as PersistedSession;
            if (!parsed || typeof parsed.activeScreenId !== "string") {
                return null;
            }

            return {
                activeScreenId: parsed.activeScreenId,
                screenHistory: Array.isArray(parsed.screenHistory) ? parsed.screenHistory : [],
                updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
            };
        } catch (e) {
            void e;
            return null;
        }
    }

    private _persistSession(): void {
        if (!this._isStorageAvailable()) {
            return;
        }

        try {
            const session: PersistedSession = {
                activeScreenId: this.state.activeScreenId || "",
                screenHistory: this._screenHistory,
                updatedAt: Date.now(),
            };

            window.localStorage.setItem(this._sessionStorageKey, JSON.stringify(session));
        } catch (e) {
            void e;
        }
    }

    private _isStorageAvailable(): boolean {
        try {
            return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
        } catch (e) {
            void e;
            return false;
        }
    }

    private _getScriptApi(): TerminalScriptApi {
        return {
            getActiveScreenId: () => this.state.activeScreenId,
            getScreenIds: () => this._getScreenIds(),
            hasVisitedScreen: (screenId: string) => this._hasVisitedScreen(screenId),
            changeScreen: (screenId: string) => this._changeScreen(screenId),
            toggleDialog: (dialogId?: string) => this._toggleDialog(dialogId),
            patchScreenElement: (screenId: string, scriptId: string, patch: Record<string, any>) => {
                return this._patchScreenElement(screenId, scriptId, patch);
            },
            ensureScreenElement: (screenId: string, scriptId: string, element: Record<string, any>) => {
                return this._ensureScreenElement(screenId, scriptId, element);
            },
            removeScreenElement: (screenId: string, scriptId: string) => {
                return this._removeScreenElement(screenId, scriptId);
            },
            getVar: (key: string) => this._scriptState[key],
            setVar: (key: string, value: any) => {
                this._scriptState[key] = value;
            },
            deleteVar: (key: string) => {
                delete this._scriptState[key];
            },
        } as TerminalScriptApi;
    }

    private _getScreenIds(): string[] {
        return this.state.screens.map((screen) => screen.id);
    }

    private _patchScreenElement(screenId: string, scriptId: string, patch: Record<string, any>): boolean {
        if (!screenId || !scriptId || !patch || typeof patch !== "object") {
            return false;
        }

        const screen = this._getScreen(screenId);
        if (!screen || !Array.isArray(screen.content)) {
            return false;
        }

        const element = screen.content.find((contentElement) => {
            return contentElement && contentElement.scriptId === scriptId;
        });
        if (!element) {
            return false;
        }

        Object.assign(element, patch);

        if (this.state.activeScreenId === screenId) {
            this.setState((prevState) => ({
                screens: [...prevState.screens],
            }));
        }

        return true;
    }

    private _ensureScreenElement(screenId: string, scriptId: string, element: Record<string, any>): boolean {
        if (!screenId || !scriptId || !element || typeof element !== "object") {
            return false;
        }

        const screen = this._getScreen(screenId);
        if (!screen || !Array.isArray(screen.content)) {
            return false;
        }

        const existing = screen.content.find((contentElement) => {
            return contentElement && contentElement.scriptId === scriptId;
        });
        if (existing) {
            return true;
        }

        const generated = this._generateScreenData({
            ...element,
            scriptId,
        });
        if (!generated) {
            return false;
        }

        screen.content.push(generated);

        if (this.state.activeScreenId === screenId) {
            this.setState((prevState) => ({
                screens: [...prevState.screens],
            }));
        }

        return true;
    }

    private _removeScreenElement(screenId: string, scriptId: string): boolean {
        if (!screenId || !scriptId) {
            return false;
        }

        const screen = this._getScreen(screenId);
        if (!screen || !Array.isArray(screen.content)) {
            return false;
        }

        const index = screen.content.findIndex((contentElement) => {
            return contentElement && contentElement.scriptId === scriptId;
        });
        if (index < 0) {
            return false;
        }

        screen.content.splice(index, 1);

        if (this.state.activeScreenId === screenId) {
            this.setState((prevState) => ({
                screens: [...prevState.screens],
            }));
        }

        return true;
    }

    private _notifyScriptScreenChanged(screenId: string): void {
        this.props.onScreenChanged && this.props.onScreenChanged(screenId);

        if (!this._script || !this._script.onScreenChanged) {
            return;
        }

        this._script.onScreenChanged(screenId, this._getScriptApi());
    }

    private _clearScreenDoneTimer(): void {
        if (this._screenDoneTimerId !== null) {
            window.clearTimeout(this._screenDoneTimerId);
            this._screenDoneTimerId = null;
        }
    }

    private _handleScreenDone(screenId: string): void {
        const screen = this._getScreen(screenId);
        if (!screen || !screen.onDone || !screen.onDone.target) {
            return;
        }

        const delayMsRaw = screen.onDone.delayMs;
        const delayMs = typeof delayMsRaw === "number" && Number.isFinite(delayMsRaw)
            ? Math.max(0, Math.floor(delayMsRaw))
            : 0;

        this._clearScreenDoneTimer();
        this._screenDoneTimerId = window.setTimeout(() => {
            this._screenDoneTimerId = null;
            if (this.state.activeScreenId !== screenId) {
                return;
            }

            this._changeScreen(screen.onDone.target);
        }, delayMs);
    }

    // we're off to the races!
    private _activateScreen(): void {
        const screen = this._getScreen(this.state.activeScreenId);
        if (!screen || !screen.content || !screen.content.length) {
            return;
        }

        // The alien folder/file-system view renders its own two-pane layout
        // instead of the sequential teletype flow, so mark it ready immediately
        // (like a static screen) so folder navigation is active right away.
        if (this._isFolderScreen(screen)) {
            screen.content.forEach((element) => {
                element.state = ScreenDataState.Done;
            });

            this.setState({
                status: AppStatus.Done,
                activeElementId: null,
            }, () => {
                this._persistSession();
                this._handleScreenDone(screen.id);
            });
            return;
        }

        // update the app status
        const status = AppStatus.Active;

        // depending on the screen type, we perform different actions here
        switch (screen.type) {
            case ScreenType.Static:
                screen.content.forEach((element) => {
                    element.state = ScreenDataState.Done;
                });

                this.setState({
                    status: AppStatus.Done,
                    activeElementId: null,
                }, () => {
                    this._persistSession();
                    this._handleScreenDone(screen.id);
                });
                break;

            case ScreenType.Screen:
                screen.content[0].state = ScreenDataState.Active;

                this.setState({
                    status,
                    activeElementId: screen.content[0].id,
                }, () => this._persistSession());
                break;

            default: // do nothing
                break;
        }
    }

    private _buildScreen(src: any): Screen {
        // try to parse & build the screen
        const id = src.id || null;
        const type = this._getScreenType(src.type);
        const content = this._parseScreenContent(src.content).flat(); // flatten to one dimension
        const onDone = src.onDone
            && typeof src.onDone === "object"
            && typeof src.onDone.target === "string"
            ? {
                target: src.onDone.target,
                delayMs: typeof src.onDone.delayMs === "number"
                    ? Math.max(0, Math.floor(src.onDone.delayMs))
                    : undefined,
            } as ScreenOnDone
            : undefined;
        const defaultTextSpeed = typeof src?.defaultTextSpeed === "number"
            && Number.isFinite(src.defaultTextSpeed)
            && src.defaultTextSpeed > 0
            ? src.defaultTextSpeed
            : undefined;

        const layout = typeof src.layout === "string" ? src.layout.trim().toLowerCase() : undefined;
        const title = typeof src.title === "string" ? src.title : undefined;
        const headerTitle = typeof src.headerTitle === "string" ? src.headerTitle : undefined;

        // if this screen is invalid for any reason, skip it
        if (!id || !type) {
            return;
        }

        return {
            id,
            type,
            content,
            onDone,
            defaultTextSpeed,
            defaultFontSize: parseFontSize(src?.defaultFontSize),
            layout,
            title,
            headerTitle,
        };
    }

    private _getScreenType(type: string): ScreenType {
        switch (type.toLowerCase()) {
            case "screen":
                return ScreenType.Screen;

            case "static":
                return ScreenType.Static;

            case "filesystem":
            case "file system":
            case "file-system":
                return ScreenType.FileSystem;

            default:
                return ScreenType.Unknown;
        }
    }

    private _renderScreen(): (ReactElement | null)[] | null {
        // get the active screen
        const screen = this._getScreen(this.state.activeScreenId);
        if (!screen) {
            return null;
        }

        // keep the alien menu-cursor order in sync with what's on screen
        if (this._isAlien()) {
            this._alienMenuIds = this._computeAlienMenuIds();
        }

        // loop through the screen contents & render each element
        return screen.content.map((element, index) => {
            // wrap a div around the element based on its state

            // if it's ready, do nothing
            if (element.state === ScreenDataState.Ready) {
                return null;
            }

            // if it's active, render it animated
            if (element.state === ScreenDataState.Active) {
                return (
                    <div className="active" key={index}>
                        {this._renderActiveElement(element, index, screen)}
                    </div>
                );
            }

            // if it's done, render it static
            if (element.state === ScreenDataState.Done) {
                return (
                    <div className="rendered" key={index}>
                        {this._renderStaticElement(element, index)}
                    </div>
                );
            }

            // unknown
            return null;
        });
    }

    private _getScreen(id: string): Screen {
        return this.state.screens.find(element => element.id === id);
    }

    private _hasVisitedScreen(screenId: string): boolean {
        if (!screenId) {
            return false;
        }

        if (this.state.activeScreenId === screenId) {
            return true;
        }

        return this._screenHistory.includes(screenId);
    }

    private _parseScreenContent(content: any[]): ScreenData[] {
        if (!content) {
            return [];
        }

        const parsed = content.map(element => this._parseScreenContentElement(element)).flat();
        return parsed.map(element => this._generateScreenData(element));
    }

    private _generateScreenData(element: any): ScreenData {
        const data = this._generateScreenDataRaw(element);

        // Fold the element's text alignment into the class name that reaches the
        // DOM, so every rendered element type picks it up without per-type edits.
        if (data && element && typeof element === "object") {
            const alignClassName = getTextAlignClassName(element.align);
            if (alignClassName) {
                data.className = data.className
                    ? `${data.className} ${alignClassName}`
                    : alignClassName;
            }
            // and its font size the same way
            const fontSizeClassName = getFontSizeClassName(element.fontSize);
            if (fontSizeClassName) {
                data.className = data.className
                    ? `${data.className} ${fontSizeClassName}`
                    : fontSizeClassName;
            }
        }

        return data;
    }

    private _generateScreenDataRaw(element: any): ScreenData {
        // TODO: build the data object based on the element type
        // e.g. typeof element === "string" --> create a new ScreenData Text object
        const id = nanoid();

        // if an element has "load" property, its requires more work
        // to prepare so it's can't yet be considered "ready".
        const onLoad = element.onLoad || null;
        // if an element requires more loading, we'll shove its id in the queue
        if (onLoad) {
            const loadingQueue = [...this.state.loadingQueue];
            loadingQueue.push(element.id);
            this.setState({
                loadingQueue
            });
        }
        const state = onLoad ? ScreenDataState.Unloaded : ScreenDataState.Ready;

        // text-only elements can be added as strings in the JSON data; they don't need any object wrappers
        if (typeof element === "string") {
            return {
                id,
                type: ScreenDataType.Text,
                text: element,
                state,
                onLoad,
            }
        }

        // everything else requires a wrapper containing a "type" attribute, so we'll need to parse those here
        if (!element.type) {
            return;
        }

        switch (element.type.toLowerCase()) {
            case "text":
                return {
                    id,
                    type: ScreenDataType.Text,
                    scriptId: element.scriptId,
                    text: element.text,
                    className: element.className,
                    state,
                    speed: element.speed,
                    onLoad,
                }

            case "button":
                return {
                    id,
                    type: ScreenDataType.Button,
                    scriptId: element.scriptId,
                    target: element.target,
                    className: element.className,
                    text: element.text,
                    state,
                    speed: element.speed,
                    onLoad,
                };

            case "href":
            case "link":
                return {
                    id,
                    type: ScreenDataType.Link,
                    scriptId: element.scriptId,
                    target: element.target,
                    className: element.className,
                    text: element.text,
                    state,
                    speed: element.speed,
                    onLoad,
                };
            

            case "image":
            case "bitmap":
                const scale = typeof element.scale === "number"
                    ? element.scale
                    : (typeof element.size === "number" ? element.size : undefined);
                return {
                    id,
                    type: ScreenDataType.Bitmap,
                    scriptId: element.scriptId,
                    src: element.src,
                    alt: element.alt,
                    animated: !!element.animated,
                    scale,
                    fillWidth: !!element.fillWidth,
                    background: typeof element.background === "string" ? element.background : undefined,
                    className: element.className,
                    state,
                    speed: element.speed,
                    onLoad,
                };

            case "prompt":
                return {
                    id,
                    type: ScreenDataType.Prompt,
                    scriptId: element.scriptId,
                    prompt: element.prompt || PROMPT_DEFAULT,
                    className: element.className,
                    commands: element.commands,
                    allowFreeInput: !!element.allowFreeInput,
                    caseSensitive: element.caseSensitive !== false,
                    cursor: element.cursor === true,
                    inputAction: element.inputAction,
                    state,
                    speed: element.speed,
                    onLoad,
                };

            case "login":
                return {
                    id,
                    type: ScreenDataType.Login,
                    scriptId: element.scriptId,
                    usernamePrompt: typeof element.usernamePrompt === "string" ? element.usernamePrompt : "username> ",
                    passwordPrompt: typeof element.passwordPrompt === "string" ? element.passwordPrompt : "password> ",
                    usernameCaseSensitive: element.usernameCaseSensitive !== false,
                    hideUsername: element.hideUsername === true,
                    passwordCaseSensitive: element.passwordCaseSensitive !== false,
                    hidePassword: element.hidePassword !== false,
                    credentials: Array.isArray(element.credentials)
                        ? element.credentials
                            .filter((entry: any) => {
                                return entry
                                    && typeof entry === "object"
                                    && typeof entry.username === "string"
                                    && typeof entry.password === "string";
                            })
                            .map((entry: any) => {
                                const normalized: any = {
                                    username: entry.username,
                                    password: entry.password,
                                };
                                if (entry.action && typeof entry.action === "object") {
                                    normalized.action = entry.action;
                                }
                                if (typeof entry.target === "string") {
                                    normalized.target = entry.target;
                                }
                                return normalized;
                            })
                        : [],
                    noMatchAction: element.noMatchAction && typeof element.noMatchAction === "object"
                        ? element.noMatchAction
                        : (
                            typeof element.noMatchTarget === "string" && element.noMatchTarget.trim().length
                                ? {
                                    type: "link",
                                    target: element.noMatchTarget,
                                }
                                : undefined
                        ),
                    className: element.className,
                    state,
                    speed: element.speed,
                    onLoad,
                };

            case "toggle":
                return {
                    id,
                    type: ScreenDataType.Toggle,
                    scriptId: element.scriptId,
                    states: element.states,
                    speed: element.speed,
                    state,
                };

            case "list":
                return {
                    id,
                    type: ScreenDataType.List,
                    scriptId: element.scriptId,
                    states: element.states,
                    speed: element.speed,
                    state,
                };

            case "dropdown":
                return {
                    id,
                    type: ScreenDataType.Dropdown,
                    scriptId: element.scriptId,
                    states: element.states,
                    className: element.className,
                    speed: element.speed,
                    state,
                };

            case "table":
            case "datatable":
                return {
                    id,
                    type: ScreenDataType.Table,
                    scriptId: element.scriptId,
                    title: typeof element.title === "string" ? element.title : undefined,
                    columns: Array.isArray(element.columns) ? element.columns : undefined,
                    rows: Array.isArray(element.rows) ? element.rows : [],
                    border: typeof element.border === "string" ? element.border.toLowerCase() : undefined,
                    sortable: element.sortable === true,
                    filter: element.filter === true,
                    pageSize: typeof element.pageSize === "number" ? element.pageSize : undefined,
                    sort: element.sort,
                    emptyText: typeof element.emptyText === "string" ? element.emptyText : undefined,
                    footer: element.footer !== false,
                    className: element.className,
                    state,
                    speed: element.speed,
                    onLoad,
                };

            case "reportcomposer":
                return {
                    id,
                    type: ScreenDataType.ReportComposer,
                    scriptId: element.scriptId,
                    titleTemplate: element.titleTemplate,
                    template: element.template,
                    composerId: this._normalizeReportComposerId(element.composerId),
                    saveTarget: element.saveTarget,
                    cancelTarget: element.cancelTarget,
                    state,
                };

            case "reportlist":
                return {
                    id,
                    type: ScreenDataType.ReportList,
                    scriptId: element.scriptId,
                    composerId: this._normalizeReportComposerId(element.composerId),
                    emptyText: typeof element.emptyText === "string" ? element.emptyText : undefined,
                    className: element.className,
                    state,
                    speed: element.speed,
                    onLoad,
                };

            case "mainframegame":
                return {
                    id,
                    type: ScreenDataType.MainframeGame,
                    scriptId: element.scriptId,
                    className: element.className,
                    state,
                    onLoad,
                };

            default:
                return;
        }
    }

    private _getTableProps(element: any) {
        return {
            title: element.title,
            columns: element.columns,
            rows: element.rows,
            border: element.border,
            sortable: element.sortable,
            filter: element.filter,
            pageSize: element.pageSize,
            sort: element.sort,
            emptyText: element.emptyText,
            footer: element.footer,
            className: element.className,
        };
    }

    // Arrow keys should drive the first interactive table straight away, unless
    // something else on the screen already wants the keyboard (a prompt/login).
    private _shouldAutoFocusTable(element: any): boolean {
        const screen = this._getScreen(this.state.activeScreenId);
        if (!screen || this.state.activeDialogId) {
            return false;
        }
        const firstTable = screen.content.find((entry) => entry && entry.type === ScreenDataType.Table);
        if (!firstTable || firstTable.id !== element.id) {
            return false;
        }
        return !screen.content.some((entry) => entry
            && (entry.type === ScreenDataType.Prompt || entry.type === ScreenDataType.Login));
    }

    // each printed table line gets the keystroke + carriage clatter
    private _handleTableLineDrawn(): void {
        this._handleTeletypeCharDrawn("#", 0);
        this._handleTeletypeNewLine();
    }

    private _getCyclerText(states: any[]): string {
        if (!states || !states.length) {
            return "";
        }

        const active = states.find((item: any) => item && item.active === true);
        const candidate = active || states[0];

        if (typeof candidate === "string") {
            return candidate;
        }

        return candidate && candidate.text ? candidate.text : "";
    }

    private _getCyclerClassName(className: string | undefined, states: any[]): string {
        if (!states || !states.length) {
            return className || "";
        }

        const active = states.find((item: any) => item && typeof item === "object" && item.active === true)
            || states.find((item: any) => item && typeof item === "object")
            || null;

        const stateClassName = active && typeof active.className === "string" ? active.className : "";
        return [className || "", stateClassName].filter(Boolean).join(" ").trim();
    }

    private _parseScreenContentElement(element: any): any {
        // if the element is a string, we'll want to
        // split it into chunks based on the new line character
        if (typeof element === "string") {
            return element.split("\n");
        }

        // object elements can be repeated with "loop": <count>
        if (element && typeof element === "object" && !Array.isArray(element)) {
            const loopCountRaw = element.loop;
            if (typeof loopCountRaw === "number" && Number.isFinite(loopCountRaw)) {
                const loopCount = Math.max(0, Math.floor(loopCountRaw));
                if (!loopCount) {
                    return [];
                }

                const { loop, ...template } = element;
                return Array.from({ length: loopCount }, () => {
                    return JSON.parse(JSON.stringify(template));
                });
            }
        }

        // otherwise, just return the element
        return element;
    }

    // based on the current active ScreenData, render the corresponding active element
    private _renderActiveElement(element: any, key: number, screen: Screen): ReactElement | null {
        const type = element.type;

        // if the element is text-based, like text or Link, render instead a
        // teletype component
        if (type === ScreenDataType.Text || type === ScreenDataType.Link || type === ScreenDataType.Button || type === ScreenDataType.Prompt || type === ScreenDataType.Login
        ) {
            const sourceText = type === ScreenDataType.Prompt
                ? element.prompt
                : (type === ScreenDataType.Login ? element.usernamePrompt : element.text);
            const text = sourceText || "";
            // text elements are the only ones rendered as markdown once they're done typing
            const markdown = type === ScreenDataType.Text;
            const speed = this._getResolvedTextSpeed(element, screen);
            const handleRendered = () => this._activateNextScreenData();
            return (
                <Teletype
                    key={key}
                    text={text}
                    markdown={markdown}
                    onComplete={handleRendered}
                    onNewLine={this._handleTeletypeNewLine}
                    onCharDrawn={this._handleTeletypeCharDrawn}
                    autocomplete={this.state.skipTextAnimation}
                    className={type === ScreenDataType.Button ? [element.className, "__button__"].filter(Boolean).join(" ") : element.className}
                    speed={speed}
                />
            );
        }

        // the toggle gets its text from the states array
        if (type === ScreenDataType.Toggle) {
            const text = this._getCyclerText(element.states);
            const className = this._getCyclerClassName(element.className, element.states);
            const speed = this._getResolvedTextSpeed(element, screen);
            const handleRendered = () => this._activateNextScreenData();
            return (
                <Teletype
                    key={key}
                    text={text}
                    onComplete={handleRendered}
                    onNewLine={this._handleTeletypeNewLine}
                    onCharDrawn={this._handleTeletypeCharDrawn}
                    autocomplete={this.state.skipTextAnimation}
                    className={className}
                    speed={speed}
                />
            );
        }

        if (type === ScreenDataType.List) {
            const text = this._getCyclerText(element.states);
            const className = this._getCyclerClassName(element.className, element.states);
            const speed = this._getResolvedTextSpeed(element, screen);
            const handleRendered = () => this._activateNextScreenData();
            return (
                <Teletype
                    key={key}
                    text={text}
                    onComplete={handleRendered}
                    onNewLine={this._handleTeletypeNewLine}
                    onCharDrawn={this._handleTeletypeCharDrawn}
                    autocomplete={this.state.skipTextAnimation}
                    className={className}
                    speed={speed}
                />
            );
        }

        // the dropdown, like the toggle, gets its text from the states array
        if (type === ScreenDataType.Dropdown) {
            const text = this._getCyclerText(element.states);
            const className = this._getCyclerClassName(element.className, element.states);
            const speed = this._getResolvedTextSpeed(element, screen);
            const handleRendered = () => this._activateNextScreenData();
            return (
                <Teletype
                    key={key}
                    text={text}
                    onComplete={handleRendered}
                    onNewLine={this._handleTeletypeNewLine}
                    onCharDrawn={this._handleTeletypeCharDrawn}
                    autocomplete={this.state.skipTextAnimation}
                    className={className}
                    speed={speed}
                />
            );
        }

        // tables "print" line by line like a line printer
        if (type === ScreenDataType.Table) {
            return (
                <DataTable
                    key={key}
                    {...this._getTableProps(element)}
                    printing={true}
                    speed={typeof element.speed === "number" ? element.speed : undefined}
                    autocomplete={this.state.skipTextAnimation}
                    onComplete={() => this._activateNextScreenData()}
                    onLineDrawn={this._handleTableLineDrawn}
                />
            );
        }

        if (type === ScreenDataType.Bitmap) {
            const handleRendered = () => this._activateNextScreenData();
            return (
                <Bitmap
                    key={key}
                    className={element.className}
                    src={element.src}
                    alt={element.alt}
                    animated={element.animated}
                    scale={element.scale}
                    fillWidth={element.fillWidth}
                    background={element.background}
                    onComplete={handleRendered}
                />
            );
        }

        // otherwise, just activate the next element
        this._activateNextScreenData();
        return null;
    }

    // renders the final, interactive element to the screen
    private _renderStaticElement(element: any, key: number): ReactElement | null {
        const className = element.className || "";
        const handleRendered = () => {
            this._setElementState(element.id, ScreenDataState.Done);
        };

        if (element.type === ScreenDataType.Text) {
            // \0 is the ASCII null character to ensure empty lines aren't collapsed
            // https://en.wikipedia.org/wiki/Null_character
            const text = element.text.length ? element.text : "\0";
            return (
                <Text
                    key={key}
                    className={className}
                    text={text}
                    onRendered={handleRendered}
                />
            );
        }

        // link (and button: a link that always changes screen)
        if (element.type === ScreenDataType.Link || element.type === ScreenDataType.Button) {
            const isButton = element.type === ScreenDataType.Button;
            // in the alien skin, links become a keyboard-navigable menu: the
            // highlighted row is inverted, and hovering syncs the cursor.
            let linkClassName = isButton ? [className, "__button__"].filter(Boolean).join(" ") : className;
            let onHover: (() => void) | undefined;
            if (this._isAlien()) {
                const menuIndex = this._alienMenuIds.indexOf(element.id);
                if (menuIndex >= 0) {
                    const selected = menuIndex === this.state.alienSelectedIndex;
                    linkClassName = [linkClassName, "alien-menu-item", selected ? "alien-selected" : null]
                        .filter(Boolean)
                        .join(" ")
                        .trim();
                    onHover = () => this._setAlienSelection(menuIndex);
                }
            }

            return (
                <Link
                    key={key}
                    text={element.text}
                    target={element.target}
                    className={linkClassName}
                    onClick={isButton ? this._handleButtonClick : this._handleLinkClick}
                    onRendered={handleRendered}
                    onHover={onHover}
                />
            );
        }

        // bitmap
        if (element.type === ScreenDataType.Bitmap) {
            const onComplete = () => {
                // this._activateNextScreenData();
                this._setElementState(element.id, ScreenDataState.Done);
            };
            return (
                <Bitmap
                    key={key}
                    className={className}
                    src={element.src}
                    alt={element.alt}
                    animated={element.animated}
                    scale={element.scale}
                    fillWidth={element.fillWidth}
                    background={element.background}
                    onComplete={onComplete}
                    autocomplete={true}
                />
            );
        }

        // prompt
        if (element.type === ScreenDataType.Prompt) {
            return (
                <Prompt
                    key={key}
                    className={className}
                    disabled={!!this.state.activeDialogId}
                    prompt={element.prompt}
                    commands={element.commands}
                    allowFreeInput={element.allowFreeInput}
                    caseSensitive={element.caseSensitive}
                    cursor={element.cursor}
                    inputAction={element.inputAction}
                    onCommand={this._handlePromptCommand}
                    onEnter={this._handlePromptEnter}
                />
            );
        }

        if (element.type === ScreenDataType.Login) {
            const handleSubmit = (username: string, password: string) => {
                this._handleLoginSubmit(username, password, element);
            };

            return (
                <LoginPrompt
                    key={key}
                    className={className}
                    disabled={!!this.state.activeDialogId}
                    usernamePrompt={element.usernamePrompt}
                    passwordPrompt={element.passwordPrompt}
                    usernameCaseSensitive={element.usernameCaseSensitive}
                    hideUsername={element.hideUsername}
                    passwordCaseSensitive={element.passwordCaseSensitive}
                    hidePassword={element.hidePassword}
                    onSubmit={handleSubmit}
                    onEnter={this._handlePromptEnter}
                />
            );
        }

        // prompt
        if (element.type === ScreenDataType.Toggle) {
            return (
                <Toggle
                    key={key}
                    className={className}
                    states={element.states}
                    onClick={this._handleToggleClick}
                />
            );
        }

        if (element.type === ScreenDataType.List) {
            return (
                <List
                    key={key}
                    className={className}
                    states={element.states}
                    onClick={this._handleToggleClick}
                />
            );
        }

        if (element.type === ScreenDataType.Dropdown) {
            return (
                <Dropdown
                    key={key}
                    className={className}
                    states={element.states}
                    onClick={this._handleToggleClick}
                />
            );
        }

        if (element.type === ScreenDataType.Table) {
            return (
                <DataTable
                    key={key}
                    {...this._getTableProps(element)}
                    autoFocus={this._shouldAutoFocusTable(element)}
                    onRowSelect={this._handleLinkClick}
                />
            );
        }

        if (element.type === ScreenDataType.ReportList) {
            const reports = this._getReportsForComposer(element.composerId).slice().reverse();
            const emptyText = typeof element.emptyText === "string" && element.emptyText.trim().length
                ? element.emptyText
                : "[NO REPORTS SAVED]";
            return (
                <div key={key} className={["__report_list__", className].filter(Boolean).join(" ").trim()}>
                    {!reports.length && (
                        <Text
                            text={emptyText}
                            className={className}
                            onRendered={handleRendered}
                        />
                    )}
                    {reports.map((report, index) => (
                        <Link
                            key={report.id}
                            text={`> ${report.title}`}
                            target={`${USER_REPORT_SCREEN_PREFIX}${report.id}`}
                            className={className}
                            onClick={this._handleLinkClick}
                            onRendered={index === 0 ? handleRendered : undefined}
                        />
                    ))}
                </div>
            );
        }

        if (element.type === ScreenDataType.ReportComposer) {
            const handleSave = (value: string, title: string) => {
                this._handleReportSave(value, element.saveTarget, element.composerId, title);
            };
            const handleCancel = () => {
                element.cancelTarget && this._changeScreen(element.cancelTarget);
            };

            return (
                <ReportComposer
                    key={key}
                    className={className}
                    titleTemplate={element.titleTemplate}
                    template={element.template}
                    onSave={handleSave}
                    onCancel={handleCancel}
                />
            );
        }

        if (element.type === ScreenDataType.MainframeGame) {
            return (
                <Suspense key={key} fallback={null}>
                    <MainframeGame
                        className={className}
                        onPhaseChange={this.props.onMainframePhaseChange}
                    />
                </Suspense>
            );
        }

        return null;
    }

    private _transitionToScreen(targetScreen: string, isBackNavigation = false): void {
        const currentScreenId = this.state.activeScreenId;

        if (!targetScreen) {
            return;
        }

        this._clearScreenDoneTimer();

        const screen = this._getScreen(targetScreen);
        if (!screen || !screen.content || !screen.content.length) {
            return;
        }

        if (isBackNavigation) {
            void this._playPowerOff();
        } else {
            void this._playPowerOn();
        }

        if (currentScreenId) {
            this._unloadScreen();
        }

        this.setState({
            activeScreenId: targetScreen,
            activeElementId: null,
            skipTextAnimation: false,
            alienSelectedIndex: 0,
            alienItemIndex: 0,
            alienColumn: "folders",
            alienOpenScreenId: null,
            alienFolderPath: [],
        }, () => {
            this._activateScreen();
            this._notifyScriptScreenChanged(targetScreen);
        });
    }

    private _goBack(fallbackTarget?: string): void {
        const currentScreenId = this.state.activeScreenId;
        let previousScreenId = "";

        while (this._screenHistory.length) {
            const candidate = this._screenHistory[this._screenHistory.length - 1];
            const candidateScreen = this._getScreen(candidate);
            if (candidate
                && candidate !== currentScreenId
                && candidateScreen
                && candidateScreen.content
                && candidateScreen.content.length) {
                previousScreenId = candidate;
                break;
            }

            this._screenHistory.pop();
        }

        const targetScreen = previousScreenId || fallbackTarget || "";
        if (!targetScreen || targetScreen === currentScreenId) {
            return;
        }

        const target = this._getScreen(targetScreen);
        if (!target || !target.content || !target.content.length) {
            return;
        }

        if (previousScreenId) {
            this._screenHistory.pop();
        }

        this._transitionToScreen(targetScreen, true);
    }

    private _changeScreen(targetScreen: string): void {
        const currentScreenId = this.state.activeScreenId;
        const isSameScreen = targetScreen === currentScreenId;

        // ignore invalid transitions
        if (!targetScreen) {
            return;
        }

        const screen = this._getScreen(targetScreen);
        if (!screen || !screen.content || !screen.content.length) {
            return;
        }

        let isBackNavigation = false;
        if (currentScreenId && !isSameScreen) {
            const previousScreenId = this._screenHistory.length
                ? this._screenHistory[this._screenHistory.length - 1]
                : null;

            if (previousScreenId && previousScreenId === targetScreen) {
                isBackNavigation = true;
                this._screenHistory.pop();
            } else {
                this._screenHistory.push(currentScreenId);
            }
        }

        this._transitionToScreen(targetScreen, isBackNavigation);
    }

    private _setElementState(id: string, state: ScreenDataState): void {
        const screen = this._getScreen(this.state.activeScreenId);
        const content = screen.content.find(element => element.id === id);

        // only change the state if we need to
        if (content && (content.state !== state)) {
            content.state = state;
        }
    }

    private _unloadScreen(): void {
        // go through the current screen elements, setting
        // their states to ScreenDataState.Ready
        const screen = this._getScreen(this.state.activeScreenId);
        screen.content.forEach(element => {
            element.state = ScreenDataState.Unloaded;
        });
    }

    private _getScreenDataById(id: string): any {
        const screen = this._getScreen(this.state.activeScreenId);
        return screen.content.find(element => element.id === id);
    }

    // find the currently active element and, if possible, activate it
    private _activateNextScreenData(): void {
        const screen = this._getScreen(this.state.activeScreenId);
        const activeIndex = screen.content.findIndex(element => element.state === ScreenDataState.Active);

        // nothing is active
        if (activeIndex === -1) {
            return;
        }

        // we're done with this element now
        screen.content[activeIndex].state = ScreenDataState.Done;

        // we're at the end of the array so there is no next
        if (activeIndex === screen.content.length - 1) {
            const completedScreenId = this.state.activeScreenId;
            // todo: indicate everything's done
            this.setState({
                activeElementId: null,
                status: AppStatus.Done,
            }, () => this._handleScreenDone(completedScreenId));

            return;
        }

        // otherwise, activate the next one
        screen.content[activeIndex + 1].state = ScreenDataState.Active;

        // todo: indicate everything's done
        this.setState({
            activeElementId: screen.content[activeIndex + 1].id,
        });
    }

    private _getActiveScreenData(): ScreenData {
        const screen = this._getScreen(this.state.activeScreenId);
        const activeIndex = screen.content.findIndex(element => element.state === ScreenDataState.Active);

        // is something active?
        if (activeIndex > -1) {
            return screen.content[activeIndex];
        }

        // otherwise set & return the first element
        const firstData = screen.content[0];

        // unless that element is already done or not yet loaded
        if (firstData.state === ScreenDataState.Done || firstData.state === ScreenDataState.Unloaded) {
            return null;
        }


        firstData.state = ScreenDataState.Active;
        return firstData;
    }

    private _setActiveScreenDataByIndex(index: number): void {
        const screen = this._getScreen(this.state.activeScreenId);
        screen.content[index].state = ScreenDataState.Active;
    }

    private _toggleDialog(dialogId?: string): void {
        // TODO: check if targetDialog is a valid dialog
        this.setState({
            activeDialogId: dialogId || null,
        }, () => this._persistSession());
    }

    private _readShipLogs(): ShipLogEntry[] {
        if (!this._isStorageAvailable()) {
            return [];
        }

        try {
            const raw = window.localStorage.getItem(this._shipLogStorageKey);
            if (!raw) {
                return [];
            }

            const parsed = JSON.parse(raw) as ShipLogEntry[];
            if (!Array.isArray(parsed)) {
                return [];
            }

            return parsed.filter((entry) => {
                return entry
                    && typeof entry.id === "string"
                    && typeof entry.createdAt === "string"
                    && typeof entry.text === "string";
            });
        } catch (e) {
            void e;
            return [];
        }
    }

    private _persistShipLogs(): void {
        if (!this._isStorageAvailable()) {
            return;
        }

        try {
            window.localStorage.setItem(this._shipLogStorageKey, JSON.stringify(this._shipLogs));
        } catch (e) {
            void e;
        }
    }

    private _formatShipLogTimestamp(): string {
        const iso = new Date().toISOString();
        return `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;
    }

    private _normalizeReportComposerId(value: any): string {
        if (typeof value !== "string") {
            return DEFAULT_REPORT_COMPOSER_ID;
        }

        const normalized = value.trim();
        return normalized.length ? normalized : DEFAULT_REPORT_COMPOSER_ID;
    }

    private _getReportsForComposer(composerIdRaw: any): UserReport[] {
        const composerId = this._normalizeReportComposerId(composerIdRaw);
        return this._userReports.filter((report) => this._normalizeReportComposerId(report.composerId) === composerId);
    }

    private _buildShipLogLines(): string[] {
        if (!this._shipLogs.length) {
            return ["[NO USER LOG ENTRIES RECORDED]"];
        }

        const ordered = this._shipLogs.slice().reverse();
        return ordered.map((entry, index) => {
            const seq = String(this._shipLogs.length - index).padStart(3, "0");
            return `[USER LOG ${seq}] ${entry.createdAt} :: ${entry.text}`;
        });
    }

    private _hydrateShipLogEntries(screens: Screen[]): void {
        const screen = screens.find((element) => element.id === "shipLogEntries");
        if (!screen || !screen.content || !screen.content.length) {
            return;
        }

        const beginIndex = screen.content.findIndex((element) => {
            return element.type === ScreenDataType.Text && element.text === "--- BEGIN USER LOGS ---";
        });
        const endIndex = screen.content.findIndex((element) => {
            return element.type === ScreenDataType.Text && element.text === "--- END USER LOGS ---";
        });

        if (beginIndex < 0 || endIndex < 0 || beginIndex >= endIndex) {
            return;
        }

        const logLines = this._buildShipLogLines();
        const logContent = logLines.map((line) => this._generateScreenData(line));

        screen.content = [
            ...screen.content.slice(0, beginIndex + 1),
            ...logContent,
            ...screen.content.slice(endIndex),
        ];
    }

    private _appendShipLog(command: string, args?: any): void {
        const text = command.trim();
        if (!text.length) {
            return;
        }

        const entry: ShipLogEntry = {
            id: nanoid(),
            createdAt: this._formatShipLogTimestamp(),
            text,
        };

        this._shipLogs = [...this._shipLogs, entry];
        this._persistShipLogs();

        this.setState((prevState) => {
            const screens = [...prevState.screens];
            this._hydrateShipLogEntries(screens);
            return { screens };
        }, () => {
            if (args && args.target) {
                this._changeScreen(args.target);
            }
        });
    }

    private _readUserReports(): UserReport[] {
        if (!this._isStorageAvailable()) {
            return [];
        }

        try {
            const raw = window.localStorage.getItem(this._userReportStorageKey);
            if (!raw) {
                return [];
            }

            const parsed = JSON.parse(raw) as UserReport[];
            if (!Array.isArray(parsed)) {
                return [];
            }

            return parsed
                .filter((report) => {
                    return report
                    && typeof report.id === "string"
                    && typeof report.title === "string"
                    && Array.isArray(report.lines)
                    && typeof report.createdAt === "string";
                })
                .map((report) => ({
                    ...report,
                    composerId: this._normalizeReportComposerId((report as any).composerId),
                }));
        } catch (e) {
            void e;
            return [];
        }
    }

    private _persistUserReports(): void {
        if (!this._isStorageAvailable()) {
            return;
        }

        try {
            window.localStorage.setItem(this._userReportStorageKey, JSON.stringify(this._userReports));
        } catch (e) {
            void e;
        }
    }

    private _resetPersistentState(onDone?: () => void): void {
        this._screenHistory = [];
        this._scriptState = {};
        this._shipLogs = [];
        this._userReports = [];

        if (this._isStorageAvailable()) {
            try {
                window.localStorage.removeItem(this._sessionStorageKey);
                window.localStorage.removeItem(this._shipLogStorageKey);
                window.localStorage.removeItem(this._userReportStorageKey);
            } catch (e) {
                void e;
            }
        }

        this.setState((prevState) => {
            const screens = [...prevState.screens];
            this._hydrateShipLogEntries(screens);
            this._hydrateUserReportEntries(screens);
            this._upsertUserReportScreens(screens);
            return { screens };
        }, () => {
            onDone && onDone();
        });
    }

    private _handleLinkAction(action: string, target?: string, meta?: TerminalScriptActionMeta): void {
        if (this._script && this._script.onAction) {
            const handled = this._script.onAction(action, target, meta || {
                source: "internal",
            }, this._getScriptApi());
            if (handled) {
                return;
            }
        }

        if (action === "resetState") {
            this._resetPersistentState(() => {
                target && this._changeScreen(target);
            });
            return;
        }

        if (action === "back") {
            this._goBack(target);
            return;
        }

        if (action === "dialog") {
            target && this._toggleDialog(target);
            return;
        }

        target && this._changeScreen(target);
    }

    private _buildUserReportScreen(report: UserReport): Screen {
        const id = `${USER_REPORT_SCREEN_PREFIX}${report.id}`;
        const header = report.title || `USER REPORT ${report.id.slice(0, 6).toUpperCase()}`;
        const body = report.lines.length ? report.lines : ["[NO CONTENT]"];
        const contentRaw = [
            header,
            "============================================================",
            ...body,
            "",
            "======",
            "",
            {
                text: "< BACK",
                target: [
                    {
                        type: "action",
                        action: "back",
                    },
                ],
                type: "link",
            },
        ];

        return {
            id,
            type: ScreenType.Screen,
            content: this._parseScreenContent(contentRaw),
        };
    }

    private _upsertUserReportScreens(screens: Screen[]): void {
        const retained = screens.filter((screen) => !screen.id.startsWith(USER_REPORT_SCREEN_PREFIX));
        const reportScreens = this._userReports.map((report) => this._buildUserReportScreen(report));
        screens.length = 0;
        screens.push(...retained, ...reportScreens);
    }

    private _hydrateUserReportEntries(screens: Screen[]): void {
        const comms = screens.find((screen) => screen.id === "comms");
        if (!comms || !comms.content || !comms.content.length) {
            return;
        }

        const composerIndex = comms.content.findIndex((element) => {
            return element.type === ScreenDataType.Link && element.target === "reportComposer";
        });
        const anchorIndex = comms.content.findIndex((element) => {
            return element.type === ScreenDataType.Link && element.target === "report7749c";
        });

        if (composerIndex < 0 || anchorIndex < 0 || composerIndex >= anchorIndex) {
            return;
        }

        const userLinks = this._userReports.slice().reverse().map((report) => {
            return this._generateScreenData({
                type: "link",
                text: `> ${report.title}`,
                target: `${USER_REPORT_SCREEN_PREFIX}${report.id}`,
            });
        });

        const isCorruptionMarker = (element: ScreenData): boolean => {
            return element.type === ScreenDataType.Text
                && (
                    element.text === "--- BEGIN USER REPORTS ---"
                    || element.text === "__USER_REPORTS__"
                    || element.text === "--- END USER REPORTS ---"
                    || element.text === "[NO USER REPORTS FILED]"
                );
        };

        const isUserReportLink = (element: ScreenData): boolean => {
            return element.type === ScreenDataType.Link
                && typeof element.target === "string"
                && element.target.startsWith(USER_REPORT_SCREEN_PREFIX);
        };

        const between = comms.content.slice(composerIndex + 1, anchorIndex);
        const staticReports = between.filter((element) => !isUserReportLink(element) && !isCorruptionMarker(element));

        while (staticReports.length
            && staticReports[0].type === ScreenDataType.Text
            && staticReports[0].text.trim().length === 0) {
            staticReports.shift();
        }

        while (staticReports.length
            && staticReports[staticReports.length - 1].type === ScreenDataType.Text
            && staticReports[staticReports.length - 1].text.trim().length === 0) {
            staticReports.pop();
        }

        comms.content = [
            ...comms.content.slice(0, composerIndex + 1),
            this._generateScreenData(""),
            ...userLinks,
            ...staticReports,
            ...comms.content.slice(anchorIndex),
        ];
    }

    private _handleReportSave(value: string, target?: string, composerIdRaw?: string, titleRaw?: string): void {
        const composerId = this._normalizeReportComposerId(composerIdRaw);
        const titleInput = typeof titleRaw === "string" ? titleRaw.trim() : "";
        const lines = value
            .split(/\r?\n/)
            .map((line) => line.replace(/\s+$/g, ""));

        while (lines.length && !lines[0].trim().length) {
            lines.shift();
        }
        while (lines.length && !lines[lines.length - 1].trim().length) {
            lines.pop();
        }

        if (!lines.length && !titleInput.length) {
            return;
        }

        const title = titleInput.length
            ? titleInput
            : (lines[0]?.trim().length
                ? lines[0].trim()
                : `USER REPORT ${String(this._userReports.length + 1).padStart(3, "0")}`);

        const report: UserReport = {
            id: nanoid(),
            title,
            lines,
            createdAt: this._formatShipLogTimestamp(),
            composerId,
        };

        this._userReports = [...this._userReports, report];
        this._persistUserReports();

        this.setState((prevState) => {
            const screens = [...prevState.screens];
            this._hydrateUserReportEntries(screens);
            this._upsertUserReportScreens(screens);
            return { screens };
        }, () => {
            this._changeScreen(target || "comms");
        });
    }

    private _handleLoginSubmit(username: string, password: string, element: any): void {
        const submittedUsername = typeof username === "string" ? username : "";
        const submittedPassword = typeof password === "string" ? password : "";
        const usernameCaseSensitive = element?.usernameCaseSensitive !== false;
        const passwordCaseSensitive = element?.passwordCaseSensitive !== false;
        const normalizeUsername = (value: string): string => {
            return usernameCaseSensitive ? value : value.toLowerCase();
        };
        const normalizePassword = (value: string): string => {
            return passwordCaseSensitive ? value : value.toLowerCase();
        };
        const normalizedSubmittedUsername = normalizeUsername(submittedUsername);
        const normalizedSubmittedPassword = normalizePassword(submittedPassword);
        const credentials = Array.isArray(element?.credentials) ? element.credentials : [];

        const matchedCredential = credentials.find((entry: any) => {
            if (!entry || typeof entry !== "object") {
                return false;
            }
            if (typeof entry.username !== "string" || typeof entry.password !== "string") {
                return false;
            }

            return normalizeUsername(entry.username) === normalizedSubmittedUsername
                && normalizePassword(entry.password) === normalizedSubmittedPassword;
        });

        if (matchedCredential) {
            if (matchedCredential.action && typeof matchedCredential.action === "object") {
                this._handlePromptCommand(submittedUsername, matchedCredential.action);
                return;
            }

            if (typeof matchedCredential.target === "string" && matchedCredential.target.length) {
                this._changeScreen(matchedCredential.target);
            }
            return;
        }

        if (element?.noMatchAction && typeof element.noMatchAction === "object") {
            this._handlePromptCommand(submittedUsername, element.noMatchAction);
            return;
        }

        if (typeof element?.noMatchTarget === "string" && element.noMatchTarget.length) {
            this._changeScreen(element.noMatchTarget);
        }
    }

    private _handlePromptCommand(command: string, args?: any) {
        if (this._script && this._script.onPromptCommand) {
            const handled = this._script.onPromptCommand(command, args, this._getScriptApi());
            if (handled) {
                return;
            }
        }

        // handle the various commands
        if (!args || !args.type) {
            // display an error message
            return;
        }

        switch (args.type) {
            case "link":
                // fire the change screen event
                args.target && this._changeScreen(args.target);
                break;

            case "dialog":
                args.target && this._toggleDialog(args.target);
                break;

            case "action":
                args.action && this._handleLinkAction(args.action, args.target, {
                    source: "prompt",
                    command,
                    args,
                });
                break;

            case "console":
                console.log(command, args);
                break;

            case "logEntry":
                this._appendShipLog(command, args);
                break;

            default:
                // throw an error message
                break;
        }
    }

    private _renderDialog(): ReactElement {
        const { activeDialogId, dialogs, } = this.state;

        if (!activeDialogId) {
            return null;
        }

        const dialog = dialogs.find(element => element.id === activeDialogId);
        if (!dialog) {
            return null;
        }

        const handleClose = () => this._toggleDialog();
        const handleAction = (actionIndex: number) => {
            const actions = Array.isArray((dialog as any).actions) ? (dialog as any).actions : [];
            const action = actions[actionIndex];
            this._toggleDialog();

            if (!action || typeof action !== "object") {
                return;
            }

            if (typeof action.target === "string" && action.target.length) {
                this._changeScreen(action.target);
            }
        };
        const handleDialogPromptCommand = (command: string, action: any) => {
            this._toggleDialog();
            if (action && typeof action === "object") {
                this._handlePromptCommand(command, action);
            }
        };

        return (
            <Modal
                text={dialog.content}
                className={this._getDefaultFontSizeClassName((dialog as any).defaultFontSize)}
                onClose={handleClose}
                actions={(dialog as any).showActions === true && Array.isArray((dialog as any).actions)
                    ? (dialog as any).actions
                    : undefined}
                onAction={handleAction}
                onCommand={handleDialogPromptCommand}
                onPromptEnter={this._handlePromptEnter}
            />
        );
    }

    private _handleTeletypeNewLine(): void {
        // TODO: handle lineheight/scrolling
        // const ref = this._containerRef;
        void this._playCharScroll();
        void 0;
        // console.log("scrolling!", ref);
        // const lineheight = this.props.measurements.lineHeight;
        // if (ref) {
        //     ref.current.scrollTop += lineheight;
        // }
    }

    // The entry of a LinkTarget array that applies: an explicit shiftKey match,
    // then an entry without shiftKey.
    private _pickLinkTarget(target: any[], shiftKey: boolean): any {
        const linkTargets = Array.isArray(target) ? target.filter((element) => element && typeof element === "object") : [];
        return linkTargets.find((element) => {
            return typeof element.shiftKey === "boolean" && element.shiftKey === shiftKey;
        }) || linkTargets.find((element) => typeof element.shiftKey !== "boolean") || null;
    }

    // A button always goes to its target screen, even from inside a file
    // system (where links open their target in place).
    private _handleButtonClick(target: string | any[], shiftKey: boolean): void {
        this._handleLinkClick(target, shiftKey, false);
    }

    // inPlace: inside a file system, open screens there (files in the body,
    // "filesystem" screens as subfolders) instead of navigating away. The
    // folder column's buttons pass false.
    private _handleLinkClick(target: string | any[], shiftKey: boolean, inPlace = true): void {
        void this._playCharEnter(true);

        // if it's a string, it's a screen (or a file of the open file system)
        if (typeof target === "string") {
            if (!(inPlace && this._openAlienFile(target))) {
                this._changeScreen(target);
            }
            return;
        }

        // otherwise, it's a LinkTarget array
        const linkTarget = this._pickLinkTarget(target as any[], shiftKey);
        if (linkTarget) {
            // perform the appropriate action based on type
            // TODO: type-check the object
            if (linkTarget.type === "dialog") {
                this._toggleDialog(linkTarget.target);
                return;
            }

            if (linkTarget.type === "link") {
                if (!(inPlace && typeof linkTarget.target === "string" && this._openAlienFile(linkTarget.target))) {
                    this._changeScreen(linkTarget.target);
                }
                return;
            }

            if (linkTarget.type === "action") {
                this._handleLinkAction(linkTarget.action, linkTarget.target, {
                    source: "link",
                    linkTarget,
                    shiftKey,
                });
                return;
            }

            // "hyperlink" (older modules: "href")
            if (linkTarget.type === "hyperlink" || linkTarget.type === "href") {
                // script data is untrusted: only http(s)/mailto/tel, and never hand
                // the opened page a reference back to this window
                openExternalUrl(linkTarget.target);
                return;
            }
        }
    }
}

export default Phosphor;
