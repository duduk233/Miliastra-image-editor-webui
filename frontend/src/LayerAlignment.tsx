import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceBetween,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceBetween,
  type LucideIcon
} from "lucide-react";
import { Fragment, useMemo } from "react";
import type { SceneDocument } from "./App";
import { useI18n } from "./i18n";
import { alignLayers, layerAlignmentState, type LayerAlignmentMode } from "./alignLayers";
import "./layerAlignment.css";

type Props = {
  scene: SceneDocument;
  ids: readonly string[];
  onApply: (next: SceneDocument) => void;
};

type Action = {
  mode: LayerAlignmentMode;
  icon: LucideIcon;
  zh: string;
  en: string;
  distribute?: boolean;
};

const ACTIONS: readonly Action[] = [
  { mode: "left", icon: AlignStartVertical, zh: "左对齐", en: "Align left" },
  { mode: "center", icon: AlignCenterVertical, zh: "水平居中", en: "Align horizontal centers" },
  { mode: "right", icon: AlignEndVertical, zh: "右对齐", en: "Align right" },
  { mode: "top", icon: AlignStartHorizontal, zh: "顶部对齐", en: "Align top" },
  { mode: "middle", icon: AlignCenterHorizontal, zh: "垂直居中", en: "Align vertical centers" },
  { mode: "bottom", icon: AlignEndHorizontal, zh: "底部对齐", en: "Align bottom" },
  { mode: "horizontal", icon: AlignHorizontalSpaceBetween, zh: "水平等间距", en: "Distribute horizontally", distribute: true },
  { mode: "vertical", icon: AlignVerticalSpaceBetween, zh: "垂直等间距", en: "Distribute vertically", distribute: true }
];

const COPY = {
  zh: {
    panel: "图层对齐与分布",
    locked: "所选图层已锁定",
    alignHint: "至少需要 2 个图层",
    distributeHint: "至少需要 3 个图层"
  },
  en: {
    panel: "Layer alignment and distribution",
    locked: "Selection is locked",
    alignHint: "Requires at least 2 layers",
    distributeHint: "Requires at least 3 layers"
  }
} as const;

export function LayerAlignment({ scene, ids, onApply }: Props) {
  const { lang } = useI18n();
  const copy = COPY[lang];
  const state = useMemo(() => layerAlignmentState(scene, ids), [scene, ids]);
  if (state.roots.length < 2 || state.items.length < 2) return null;
  return <section className="layer-alignment" aria-label={copy.panel}>
    <div className="layer-alignment-actions" role="toolbar" aria-label={copy.panel}>
      {ACTIONS.map(({ mode, icon: Icon, zh, en, distribute }, index) => {
        const label = lang === "zh" ? zh : en;
        const enabled = distribute ? state.canDistribute : state.canAlign;
        const reason = state.locked ? copy.locked : distribute ? copy.distributeHint : copy.alignHint;
        const title = enabled ? label : `${label} · ${reason}`;
        return <Fragment key={mode}>
          {distribute && !ACTIONS[index - 1]?.distribute ? <span className="layer-alignment-separator" aria-hidden="true" /> : null}
          <button type="button" className="layer-alignment-button" disabled={!enabled}
            title={title} aria-label={title} onClick={() => {
              if (!enabled) return;
              const next = alignLayers(scene, ids, mode);
              if (next !== scene) onApply(next);
            }}>
            <Icon size={14} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </Fragment>;
      })}
    </div>
  </section>;
}
