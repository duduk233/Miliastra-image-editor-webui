import { useI18n } from "./i18n";

export function ShortcutHelp({ isMac }: { isMac: boolean }) {
  const { t } = useI18n();
  const mod = isMac ? "⌘" : "Ctrl";
  const click = t("shortcut.click"), drag = t("shortcut.drag");
  const groups = [
    { title: "shortcut.selection", rows: [
      ["shortcut.toggle", `Shift + ${click}`, `${mod} + ${click}`],
      ["shortcut.range", `Shift + ${click}`],
      ["shortcut.cycle", `${isMac ? "⌥" : "Alt"} + ${click}`],
      ["shortcut.marquee", drag],
      ["shortcut.extend", `Shift + ${drag}`, `${mod} + ${drag}`],
      ["shortcut.all", `${mod} + A`],
      ["shortcut.nudge", "↑ ↓ ← →"],
      ["shortcut.nudgeLarge", "Shift + ↑ ↓ ← →"],
      ["shortcut.escape", "Esc"]
    ] },
    { title: "shortcut.edit", rows: [
      ["selection.copy", `${mod} + C`],
      ["shortcut.cut", `${mod} + X`],
      ["selection.paste", `${mod} + V`],
      ["groups.shortcut.paste", `${mod} + Shift + V`],
      ["selection.duplicate", `${mod} + D`, `${isMac ? "⌥" : "Alt"} + ${drag}`],
      ["selection.delete", "Delete", "Backspace"],
      ["topbar.undo", `${mod} + Z`],
      ["topbar.redo", `${mod} + Shift + Z`, `${mod} + Y`],
      ["topbar.save", `${mod} + S`]
    ] },
    { title: "tab.layers", rows: [
      ["groups.rename", "F2"],
      ["groups.group", `${mod} + G`],
      ["groups.ungroup", `${mod} + Shift + G`],
      ["groups.shortcut.lock", `${mod} + Shift + L`],
      ["selection.up", `${mod} + ]`],
      ["selection.down", `${mod} + [`],
      ["selection.top", `${mod} + Shift + ]`],
      ["selection.bottom", `${mod} + Shift + [`]
    ] },
    { title: "shortcut.view", rows: [
      ["shortcut.pan", `${t("shortcut.space")} + ${drag}`, t("shortcut.middleDrag")],
      ["shortcut.fit", `${mod} + 0`],
      ["shortcut.actual", `${mod} + 1`],
      ["canvas.zoomIn", `${mod} + +`],
      ["canvas.zoomOut", `${mod} + −`],
      ["selection.shortcuts", "?"]
    ] }
  ];
  return <div className="shortcut-list">
    {groups.map(({ title, rows }) => <section key={title}>
      <h3>{t(title)}</h3>
      <dl>{rows.map(([label, ...keys]) => (
        <div key={label}>
          <dt>{t(label)}</dt>
          <dd>{keys.map(key => <kbd key={key}>{key}</kbd>)}</dd>
        </div>
      ))}</dl>
    </section>)}
  </div>;
}
