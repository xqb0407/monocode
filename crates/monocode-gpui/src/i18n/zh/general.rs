//! GeneralPage. Terms shared with other surfaces live in `common`; only this
//! page's own copy belongs here.
pub(super) const ENTRIES: &[(&str, &str)] = &[
    (
        "Choose the language MonoCode uses. Follow system uses your computer's language when it is supported.",
        "选择 MonoCode 使用的语言。跟随系统会在受支持时使用你电脑的语言。",
    ),
    (
        "Applies to the interface right away. Technical names such as model and provider names stay as they are.",
        "会立即应用到界面。模型名称、提供方名称等技术名词保持原样。",
    ),
    (
        "Play sounds for activity, completed turns, and updates.",
        "为活动、已完成的回合和更新播放提示音。",
    ),
    (
        "Alert when reminders are due or agents finish or need input.",
        "在提醒到期、智能体完成或需要输入时通知你。",
    ),
    ("Choose where files open.", "选择文件在哪里打开。"),
    ("Wrap long lines to fit the editor.", "按编辑器宽度折行显示长行。"),
    ("Tab animations", "标签页动画"),
    (
        "Animate tabs as they open and close.",
        "在标签页打开和关闭时播放动画。",
    ),
    (
        "Show Notes in project navigation. Mention saved notes with @note.",
        "在项目导航中显示笔记。用 @note 提及已保存的笔记。",
    ),
    (
        "Press {shortcut} from any app. Return starts a session in the background; ⌘Return opens it. Change the shortcut in Keybindings.",
        "在任意应用中按下 {shortcut}。按 Return 会在后台开始会话；按 ⌘Return 打开它。可在快捷键设置中更改该快捷键。",
    ),
    ("Search as command panel", "以命令面板方式搜索"),
    (
        "Open search as a floating panel over your work instead of a page with its own tab.",
        "以悬浮在你的工作内容之上的面板打开搜索，而不是一个带独立标签页的页面。",
    ),
    (
        "Show active chats across projects. Finished chats stay until opened.",
        "跨项目显示进行中的会话。已完成的会话会保留，直到你打开它。",
    ),
    ("Show terminal for actions", "为操作显示终端"),
    (
        "Open the terminal when an action runs. Off, actions run in the background.",
        "操作运行时打开终端。关闭后操作在后台运行。",
    ),
    (
        "Where new terminals open: docked below the chat, as a tab in the right panel (Focused layout), or as their own tabs in the title bar.",
        "新终端打开的位置：停靠在对话下方、作为右侧面板中的标签页（专注布局），或作为标题栏中的独立标签页。",
    ),
    (
        "Closing a window hides it to the system tray instead of quitting, so running agents keep going. Reopen from the tray icon, and quit for real from its menu. Turn this off to have close end the window.",
        "关闭窗口时将其隐藏到系统托盘而不是退出，正在运行的智能体会继续工作。可从托盘图标重新打开，并在其菜单中真正退出。关闭此选项后，关闭窗口即结束窗口。",
    ),
    (
        "View release notes and check for app and agent updates.",
        "查看发行说明，并检查应用与智能体更新。",
    ),
    ("What's new", "新特性"),
    ("Check harness updates", "检查智能体框架更新"),
    ("Check for updates", "检查更新"),
    ("Update to {version}", "更新到 {version}"),
];
