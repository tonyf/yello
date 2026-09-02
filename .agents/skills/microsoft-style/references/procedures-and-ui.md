# Procedures and describing the UI

Microsoft style rules for writing step-by-step instructions, describing customer interactions with UI, and referring to keys, mouse, touch, pen, and devices.

## Writing step-by-step instructions

The best procedure is the one you don't need. If the UI is crystal clear and leads the customer through a task, skip the procedure. When a procedure is needed, choose the clearest presentation: a picture or infographic, a video, a one-sentence instruction, or a numbered procedure.

Document all the ways customers can interact with the UI (mouse, keyboard, voice, game controller, gesture, and any other supported input method), then write procedures that use input-neutral verbs.

### Numbered (complex) procedures

- Format procedures consistently so customers can find them by scanning.
- Consider a heading that tells customers what the instructions help them do (for example, *To add an account* or *Add an account*). Choose one phrasing style for headings and write them all in parallel structure.
- Use a separate numbered entry for each step. It's OK to combine short steps that occur in the same place in the UI.
- Most of the time, include actions that finalize a step, such as OK or Apply buttons.
- Use complete sentences.
- Use imperative verb forms — tell customers what to do.
- Use consistent sentence structures: use a phrase when you need to tell the customer where to start; otherwise start each sentence with a verb.
  **Yes:** On the ribbon, go to the **Design** tab.
  **Yes:** Open Photos.
  **Yes:** For **Alignment**, choose **Left**.
- Capitalize the first word in each step.
- Use a period after each step. Exception: when instructing customers to type input that doesn't include end punctuation, don't use a period; try to format the input on a new line.
- Limit a procedure to seven steps, preferably fewer. Try to fit all steps on the same screen.

### Single-step procedures

Use the same format as multi-step instructions, but replace the number with a bullet.

**Yes:**
**To move a group of tiles**
- On the Start screen, zoom out and drag the group where you want.

### Style of steps

Make sure the customer knows where the action takes place before you describe the action:

- If the instruction appears in the same UI where the action occurs, don't provide location details.
- If you need to make sure the customer begins in the right place, open the step with a brief phrase: *On the **Design** tab, select **Header Row**.*
- If there's a chance of confusion, provide an introductory step: *On the ribbon, go to the **Design** tab.*

### Simple sequences with right angle brackets

Abbreviate simple sequences with a greater-than symbol (>). Include a space before and after each bracket; don't bold the bracket.

**Yes:** Select **Accounts** > **Other accounts** > **Add an account**.

Only use this approach when there's a clear, obvious path through the UI and the selection method is the same for each step — don't mix things that require opening, selecting, and choosing. Accessibility note: screen readers may skip the brackets and read *Menu > Go To > Folders* as "Menu Go To Folders"; check with an accessibility expert before using this approach.

## Describing interactions with UI

Customers use many input methods (keyboard, mouse, touch, voice, and more), so use generic, input-neutral verbs. Don't use input-specific verbs such as *click* or *swipe*.

| Verb | Use for |
|---|---|
| **select** | Selecting a specific item: an option or button, a checkbox, a value from a list box, link text, a menu or shortcut-menu item, a gallery item, or keys and keyboard shortcuts. *Select the **Modify** button. Select **Open in new tab**. Select **F5**. Select **Ctrl+Alt+Delete**.* |
| **select and hold** | Pressing and holding a UI element. It's OK to add *(or right-click)* when the instruction isn't specific to touch devices: *Select and hold (or right-click) the Windows taskbar, and then select **Cascade windows**.* |
| **choose** | Choosing an option based on the customer's preference or desired outcome: *On the **Font** tab, choose the effects you want.* Also use *choose* instead of *select* when the UI text that follows begins with the word **Select**, to avoid a repeated word: *Choose **Select users**.* |
| **clear** | Clearing the selection from a checkbox: *Clear the **Header row** checkbox.* |
| **enter** | Typing or otherwise inserting a value, or typing or selecting a value in a combo box: *In the search box, enter…* |
| **go to** | Opening a menu; going to a tab or another place in the UI; going to a website or webpage: *Go to **File**, and then select **Close**.* It's OK to use *On the **XXX** tab* if the instruction is brief and continues immediately. |
| **open** | Apps and programs, panes, File Explorer, files and folders, shortcut menus. Use for websites and webpages only when necessary to match the UI; otherwise use *go to*. Don't use for commands and menus. |
| **close** | Apps and programs, panes, dialogs, files and folders, notifications and alerts, tabs; also the action a program takes when it encounters a problem and can't continue (don't confuse with *stop responding*). |
| **leave** | Websites and webpages: *Select **Submit** to complete the survey and leave this page.* |
| **switch, turn on, turn off** | Turning a toggle key or toggle switch on or off: *To keep all applied filters, turn on the **Pass all filters** toggle.* |
| **move, drag** | Moving anything from one place to another by dragging, cutting and pasting, or another method — tiles and any open window (apps, dialogs, files, panes). Use *move through* for moving around a page, through screens, or up, down, right, and left in a UI. |
| **zoom, zoom in, zoom out** | Changing the magnification of the screen or window: *Zoom in to see more details on the map.* |

Document keyboard shortcuts only if they're the most likely way the customer will accomplish a task, or as an alternative input method — usually in a separate keyboard shortcuts article.

### Alternative input methods

- If you use input-neutral instructions, provide an article that explains how to interact with the product using each available input method (mouse, keyboard, voice recognition, game controller, touch, and others).
- Be consistent in how you list mouse procedures: always list the mouse method before the keyboard method if you document both.
- Don't combine keyboard and mouse actions as if they were keyboard shortcuts unless space is limited.
  **No:** Shift+click
  **Yes:** Select Shift while clicking ….
- Always document keyboard procedures for accessibility, even if they're indicated in the UI (for example, by underlined letters).
- Assume the mouse is the primary input device; include joystick information in a table along with other alternative input devices. Refer to joystick *controls*, not *options*.
- To document multiple input methods: list steps in a table with a column per input method; or document the primary method and put alternatives in parentheses or separate sentences (*To copy the selection, click **Copy** on the toolbar. You can also press **Ctrl+C**.*); or use a To / Do this table when you must describe several ways to perform an entire procedure.
- If one step has an alternative, make the alternative a separate paragraph in the step. In a single-step procedure, separate the alternative with the word *or*.
- For several choices within one step, use a bulleted list introduced by *Do one of the following:* with each bullet stating the goal first (*To copy the selection, …*).

## UI element names and how to refer to them

- Avoid talking about UI elements (buttons, checkboxes, dialogs, menus, palettes, panes, tabs, toggles, windows). Instead, describe what the customer needs to do.
- When you must refer to a button, checkbox, command, dialog, menu, palette, pane, tab, or toggle by name, bold the name and use sentence-style capitalization unless you need to match the UI.
- Use *dialog*, not *dialog box*; use *pane*, not *blade*.
- Don't include the element-type word (*button*, *checkbox*, *dialog*, *menu*, *pane*, *tab*, *palette*, *command*) unless it adds needed clarity. Include *toggle* if it adds needed clarity.
- If an option, command, or dialog label ends with a colon or an ellipsis, don't include that end punctuation in instructions.
  **Yes:** Select **Save as**.
  **No:** Select **Save as…** or Select the **Save as** button.
- Refer to windows by name in regular text (no bold), sentence-style capitalization unless matching the UI. Use *window* only as a generic term for an area on a PC screen where apps and content appear; don't use *window* for a specific dialog, pane, or similar element.
- Enclose error messages in quotation marks when referring to them in text, with sentence-style capitalization: *If you see the error message, "Check scanner status and try again," …*

## Formatting text in instructions

In documentation and technical content:

| Element | Convention |
|---|---|
| UI labels (buttons, checkboxes, options, commands, menus, tabs, panes, palettes, toggles, dialogs) | Bold. Sentence-style capitalization unless matching the UI. |
| Key names, combinations, and sequences | Capitalize; bold in instructions. No space around the plus sign: **Ctrl+Alt+Del**. |
| Command-line commands | Bold, all lowercase: **copy** |
| Command-line options (switches, flags) | Bold; capitalize as they must be typed: **/a**, **/Aw** |
| Database names | Bold; capitalization varies: **WingtipToys** database |
| Device and port names | All uppercase: USB |
| File attributes | All lowercase. |
| File name extensions | All lowercase: .mdb, .doc |
| File names (user-defined examples) | Title-style capitalization; internal capitals OK for readability. Bold in procedures when the customer selects, types, or interacts with the name: Enter **MyTaxesFor2016**. |
| Folder and directory names (user-defined examples) | Sentence-style capitalization; internal capitals OK. Bold in procedures when the customer interacts with the name: Select **Documents**. |
| Macros | Usually all uppercase. Bold if predefined; might be monospace if user defined. |
| Markup language elements (tags) | Bold; capitalization varies: **\<img\>** |
| Mathematical constants and variables | Italic: *a2 + b2 = c2* |
| New terms | Italicize the first mention if you define it immediately in text. |
| Placeholders (in syntax and user input) | Italic: Enter *password*. |
| Products, services, apps, trademarks | Usually title-style capitalization. |
| Slashes | Spell out the term (*backslash* or *slash*) followed by the symbol in parentheses: Enter two backslashes (\\\\). |
| Strings | Sentence-style capitalization unless the referenced text differs; enclose in quotation marks: Select "Now is the time." |
| URLs | All lowercase for complete URLs. If necessary, line-break long URLs before a slash; don't hyphenate. |
| User input | Usually lowercase unless case sensitive. Bold or italic depending on the element; italicize placeholder text within input: Enter **-p** *password* |

In the UI itself and in general content (blogs, marketing), avoid bold and italic. Choose one approach and use it consistently: describe the action without naming a UI label; use wording that clearly sets off the element name; use quotation marks sparingly; or use bold formatting.

## Keyboard keys and shortcuts

- Use *keyboard shortcut* to describe a combination of keystrokes used to perform a task (for example, Alt+Ctrl+S). Don't use *accelerator key*, *fast key*, *hot key*, *quick key*, or *speed key*.
- Don't use *access key*, *shortcut key*, *Key Tip*, *key combination*, or *key sequence* in content for a general audience — use *keyboard shortcut*. In developer or technical content it's OK to distinguish an *access key* (letter or number that accesses labeled UI controls, like the *F* in Alt+F) from a *shortcut key* (key combination for a common action, like Ctrl+V), and a *key combination* (keys selected simultaneously) from a *key sequence* (keys selected sequentially) — but explain the difference.
- Use *select* to describe pressing a key on a physical or on-screen keyboard. Don't use *press*, *depress*, *hit*, or *strike*. Don't use *depressed* for an indented toolbar button unless you have no other choice.
- Use *use* when *select* might be confusing — for arrow keys or function keys where customers might think they must select all keys at once (*Use the arrow keys to move around the text.*) — and when multiple platforms or peripherals initiate the same action (*Use the controls on your keyboard or controller to run through the obstacle course.*). Be specific when teaching beginning skills. Consider a table when instructions have more than two alternatives.
- Use *select and hold* only if a delay is built into the software or hardware interaction.
- Use *keystroke*, not *keypress*.
- Use *numeric keypad* on first mention; don't use *keypad* alone unless there's no possibility of confusion with the keyboard. Don't use *numerical keypad* or *numeric keyboard*. In general, don't distinguish between the keyboard and the numeric keypad; when the customer could select two keys that look the same, direct them to the correct key: *Select the Minus sign on the numeric keypad.*
- Use *on-screen keyboard* (hyphenated). Don't use *virtual keyboard*, *soft keyboard*, *visual keyboard*, or *keyboard display*.

### Key names

- Use sentence capitalization for key names: the Shift key, the Page up key.
- Capitalize letter keys in general references (the K key). Lowercase and bold a letter key when instructing customers to enter it (enter **k**), unless it's a capital letter.
- On first mention, you can use *the* and *key* with the name if needed for clarity (*Select the **F1** key.*); on subsequent mentions, use the name alone (*Select **F1**.*).
- For a key name not in the list, use sentence capitalization and spell it as it appears on the keyboard.

| Key | Ruling |
|---|---|
| Alt, Backspace, End, Enter, Home, Insert, Pause, Reset, Shift, Tab | Capitalize. For Tab, always use *the* and *key* except in key combinations and sequences. |
| Application key | Capitalize; the key that opens a shortcut menu for a selection. |
| arrow keys | Use *the Left/Right/Up/Down arrow key* (sentence capitalization); *arrow key* is OK as a general term. Include *the* and *key* except in combinations and sequences. Don't use *direction keys*, *directional keys*, or *movement keys*. Use specific names for other navigational keys: Page up, Page down, Home, End. |
| Back, Forward | Capitalize; keys that act like the browser's Back and Forward buttons. |
| Break caps, Caps lock, Lock clear, Num lock option, Page up, Page down, Print screen, Scroll lock | Sentence capitalization. |
| Command, Control, Delete, Return, Help | Mac keyboard keys; capitalize. *Delete* = the Mac back delete key. Use *the Help key* only for the Mac key; use *the HELP key* (with *the* and *key*) to avoid confusion with the Help button. |
| Ctrl | Capitalize. Don't use for the Mac keyboard. |
| Del | Capitalize. On the Mac only, refers to the forward delete key. |
| Esc | Always *Esc*, never *Escape*. |
| F1–F12 | Capitalize the F; no space between F and the number. |
| Spacebar | Capitalize; precede with *the* except in procedures, key combinations, and key sequences. |
| Windows logo key | Capitalize *Windows*. |
| asterisk (\*) | Use *asterisk* for the \* symbol; *star* is OK for the phone keypad key. |
| at sign (@) | Pronounced *at*; in most cases don't spell out. |
| number sign (#) | Use *# key*. *Pound key (#)* is OK for a telephone keypad; *hashtag (#)* is OK for social-media metadata. |
| backtab | Don't use for Shift+Tab. |

### Special character names

- Always spell out *Plus sign*, *Minus sign*, *Hyphen*, *Period*, and *Comma* — they could be confused with an action or be hard to see. It's OK to add the character in parentheses after the name: Plus sign (+). Use discretion for common characters such as the period.
- Capitalize the spelled-out name when instructing the reader to select the key (Comma, Hyphen, Period, Minus sign, Plus sign).
- For shortcuts that include shifted punctuation, use *Shift* plus the name or symbol of the shifted key, not the unshifted key: Ctrl+Shift+?, Ctrl+Shift+\*, Ctrl+Shift+Comma.

## Mouse terminology

Most of the time, don't talk about the mouse, mouse actions, or the pointer — talk about customer interactions with the UI.

| Term | Ruling |
|---|---|
| click | Selecting an item by clicking the mouse once. Don't use *click on*. |
| click in | Only for clicking in a general area within a page, window, or other UI location. |
| double-click | Clicking twice in rapid succession. Hyphenate. Don't use *double-click on*. |
| drag | Holding down a button while moving the mouse, then releasing. Don't use *click and drag* or *drag and drop*. *Drop* alone is OK if *drag* isn't precise enough. |
| hover over, point to | Moving the pointer over an area without selecting it. Use *hover*/*hovering* as adjective and noun. Don't use *mouse over* or *move the mouse pointer to* (the latter is OK when teaching beginning skills). |
| press and hold | Only in content that teaches beginning skills. |
| right-click | Clicking with the secondary mouse button (right by default, customizable). |
| scroll | Only in content that teaches beginning skills; otherwise use a phrase such as *move through*. |
| mouse, mice | *Mouse* for one; *mice* for more than one. |
| mouse button | The left mouse button. Use *left mouse button* only for beginning skills or to avoid confusion. When a procedure uses more than one button, name only the least frequently used button. |
| right mouse button | The secondary mouse button. |
| wheel button | The third or middle button. Customers *rotate* the wheel and *click* the wheel button. |
| pointer | The pointer on the screen. Use *cursor* only for a technical audience or for the point where text or graphics will be inserted. Don't use *insertion point*. |
| busy pointer | Pointer consisting only of an activity indicator. |
| working in background pointer | Pointer consisting of both the pointer and an activity indicator. |
| double-headed arrow | Describes how the pointer looks over a split line; don't use as a name for the pointer. |

When you must show the pointer's appearance, include a picture of the pointer if possible — but use it with the word *pointer*, not instead of it.

## Touch and pen terminology

Use input-neutral terms in general. In content specific to touching a screen or using a pen, use *tap* and *double-tap* instead of *click* and *double-click*.

| Term | Ruling |
|---|---|
| tap | Selecting, opening, or activating an on-screen element with a finger or pen by tapping it once. Don't use *tap on*. |
| double-tap | Tapping twice in rapid succession. Hyphenate. Don't use *double-tap on*. |
| tap and hold | Only if the app requires it for a specific result. Don't use *touch and hold*. |
| flick | Moving one or more fingers to scroll through items on the screen. Don't use *scroll*. |
| pan | Moving the screen in multiple directions at a controlled rate (like panning a camera); for contact gestures, moving a finger, hand, or pen on the surface to move through screens or menus at a controlled rate. Don't use *drag* or *scroll* as a synonym. |
| pinch, stretch to zoom | Touching with two or more fingers and moving them toward each other (*pinch*) or apart (*stretch*) to zoom out or in. |
| rotate | Putting two or more fingers on an element and turning the hand to rotate it. |
| select | Pressing hardware buttons and keys on a keyboard (on-screen or physical). |
| select and hold | Pressing and holding an element in the UI. |
| slide | Pressing and briefly dragging an element opposite to the scroll direction, then moving it to a new location. |
| swipe | A short, quick movement opposite to the scroll direction (for example, if the page scrolls left or right, swipe an item up or down to select it). |
| swipe or slide from the edge | Swiping quickly or sliding across the screen from an edge (open charms, switch apps, show app commands, close an app). |

## Device terminology

Focus on what the customer wants to accomplish. If you must write about the device, use the most general term that works — usually *device*; sometimes *computer*, *phone*, or *wearable device*.

Device interaction verbs:

- Use *turn on* and *turn off*, not *power on*, *power off*, *switch on*, or *switch off*.
- Use *set up* for preparing hardware or software for first use.
- Use *install* and *uninstall* for adding and removing hardware drivers and apps.
- Use *connect* and *disconnect* for establishing a relationship between devices or connecting a device to a network or the internet.

| Term | Ruling |
|---|---|
| device, mobile device | *Device* for all types of computers, phones, and other devices; *mobile device* only to call out mobility. Modifying *device* is OK when it matters (point-of-sale device). |
| computer, PC | *Computer* for a computing device other than a phone, wearable, or gaming console. *PC* is OK when space is constrained, but don't switch between the two. Don't use *mobile computer*, *portable computer*, or *mobile PC*. |
| phone | Use *phone* most of the time; *mobile phone* to call out mobility; *smartphone* only to distinguish from other phones. Don't use *wireless phone*, *cell phone*, or *cellular phone*. |
| tablet, laptop | *Tablet* = touchscreen computer without a permanently attached keyboard; *laptop* = portable computer with a permanently attached keyboard. Don't use *slate* or *notebook*. |
| wearable device, fitness band | Only to differentiate worn devices. Don't use *wearable* as a noun. |
| handheld device | Only for small, limited-use real-time devices (LOB apps); prefer *device*. Don't use *handheld* as a noun, *handheld PC*, or *handheld computer*. |
| desktop | Only for a non-portable, non-server computer. Don't use as a synonym for *computer* or *PC*. |
| machine | Usually use *computer* instead. *Machine* is OK for technical audiences and in virtualization content for physical and virtual machines. |
| client, server | Use only if it's clear whether hardware or software is meant; use *client computer* or *server computer* to clarify hardware. Don't use *box*. |
| adapter | Use instead of *adaptor*. Use *network adapter*, not *network card*. |
| disc vs. disk | *Disc* for CDs and DVDs. *Disk* only for Azure cloud storage and virtual machines. Use *hard drive*, not *disk*, *fixed disk*, *hard disk*, or *disk drive*, for a PC's program storage drive. |
| display, screen, monitor | *Display* = any visual output device; *screen* = the usable portion of the display; *monitor* = a standalone or mounted display device only. |
| drive | Avoid in general-audience content — just prompt customers to save the file. *Drive* is the general term for any storage device. Use *drive C*, not *drive C:* or *C: drive*. Use *network drive*, not *remote drive*. |
| mouse, pen, controller, joystick, touchpad, trackball | Don't use *pointing device* or *input device*; name the specific device. Use *tablet pen* on first mention, *pen* thereafter. Don't use *stylus*. Joysticks have *controls*, not *options*. |
| touchscreen | One word. Use sparingly; prefer describing the interaction. |
| USB | Don't spell out. Adjective only: USB drive, USB hub, USB 3.0 port. |
