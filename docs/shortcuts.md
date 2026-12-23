# Desktop keyboard shortcuts

Open **Settings → General → Keyboard shortcuts → Edit**. Each row shows its current keys and where they work. Changes stay on this device and take effect as soon as you choose **Save changes**. The browser recorder uses its on-screen controls.

| Action | Mac default | Windows and Linux default |
| --- | --- | --- |
| Select an area | ⇧⌘2 | Ctrl + Shift + 2 |
| Capture full display | Off | Off |
| Start or stop recording | ⇧⌘6 | Ctrl + Shift + 6 |
| Save replay | ⇧⌘7 | Ctrl + Shift + 7 |
| Toggle replay | Off | Off |

**Save replay** never turns replay on. You can leave both full display capture and replay toggling unassigned.

## Change a shortcut

1. Select the keycaps next to an action or choose **Set shortcut**. With a keyboard, Tab to the button and press Enter.
2. Press a function key, or hold Command, Option or Control on Mac, or Ctrl or Alt on Windows and Linux, and press a letter or digit. You can also add Shift. Windows and Linux accept Print Screen when the system delivers the key.
3. If two actions use the same keys, choose **Swap keys**, **Move shortcut** or **Keep existing**. Esc cancels listening and Tab moves to the next control.
4. Choose **Save changes** to apply the entire set together. **Cancel** discards your edits.

To turn a shortcut off, use the clear button next to it or press Backspace or Delete while its keycaps have focus. To undo all customizations, choose **Reset defaults**, then **Save changes**.

## Where the keys work

- **System-wide** works from another app while Stillcut is running. A global shortcut can fire even when another app has focus, so choose a combination that you rarely use elsewhere.
- **In Stillcut** requires the Stillcut window in front. Move focus out of text fields and selectors first. This is the normal mode on Wayland. It can also happen when another app has already registered the combination.
- **Off** means the action has no assigned shortcut.

If nothing happens, check the scope and try another combination. The OS or a capture utility may intercept Print Screen before it reaches Stillcut. Some keyboards require Fn to send a function key. Stillcut identifies the key by its physical position, so printed letters on a non-US layout may differ from the displayed label.

See [capture controls](capture.md) for the area picker and annotation keys.
