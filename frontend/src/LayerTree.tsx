import { useRef, useState } from "react";
import type { SceneDocument } from "./App";
import { childrenOf, flattenLayers, layerIndex, layersOf, type LayerNode } from "./sceneLayers";
import { LayerIcon } from "./LayerIcon";
import { useI18n } from "./i18n";

type Modifiers = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };
type Props = {
  scene: SceneDocument;
  selected: Set<string>;
  onSelect(id: string, event: Modifiers, order: string[]): void;
  onEnter(id: string): void;
  onPatch(id: string, patch: { name?: string; visible?: boolean; locked?: boolean }): void;
  onMove(ids: string[], parent: string | null, before: string | null): void;
};

export function LayerTree({ scene, selected, onSelect, onEnter, onPatch, onMove }: Props) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [renaming, setRenaming] = useState<string | null>(null);
  const cancelRename = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [rootDrop, setRootDrop] = useState(false);
  const [drop, setDrop] = useState<{ id: string; zone: "above" | "inside" | "below" } | null>(null);
  const roots = layersOf(scene), index = layerIndex(roots), elements = new Map(scene.elements.map(e => [e.id, e]));
  const rows: { node: LayerNode; depth: number }[] = [];
  function collect(nodes: LayerNode[], depth: number) {
    for (const node of [...nodes].reverse()) {
      rows.push({ node, depth });
      if (node.kind === "group" && !collapsed.has(node.id)) collect(node.children, depth + 1);
    }
  }
  collect(roots, 0);
  const order = rows.map(row => row.node.id);
  const nameOf = (node: LayerNode) => node.kind === "group" ? node.name : elements.get(node.id)?.name || t(`shape.${elements.get(node.id)?.type}`);
  function beginRename(id: string) {
    cancelRename.current = false;
    setRenaming(id);
  }
  function endDrag() {
    setDragging(false);
    setRootDrop(false);
    setDrop(null);
  }

  return <div className={`layer-tree-container${dragging ? " is-dragging" : ""}`} onDragEnd={endDrag}>
    <div className="layer-tree" role="tree" aria-label={t("tab.layers")}>
      {rows.map(({ node, depth }) => {
        const state = index.get(node.id)!;
        const isGroup = node.kind === "group";
        const name = nameOf(node);
        const count = isGroup ? flattenLayers(node.children).length : 0;
        const hasStatus = !state.visible || state.locked;
        return <div key={node.id} role="treeitem" aria-level={depth + 1} aria-selected={selected.has(node.id)}
          aria-expanded={isGroup ? !collapsed.has(node.id) : undefined}
          className={`layer-tree-row${isGroup ? " is-group" : ""}${selected.has(node.id) ? " selected" : ""}${!state.visible ? " layer-hidden" : ""}${hasStatus ? " has-layer-status" : ""}${drop?.id === node.id ? ` drop-${drop.zone}` : ""}`}
          style={{ paddingLeft: 4 + depth * 14 }} data-layer-id={node.id} draggable={renaming !== node.id}
          onDragStart={event => {
            event.dataTransfer.setData("application/miliastra-layers", JSON.stringify(selected.has(node.id) ? [...selected] : [node.id]));
            event.dataTransfer.effectAllowed = "move";
            setDragging(true);
          }}
          onDragOver={event => {
            if (!event.dataTransfer.types.includes("application/miliastra-layers")) return;
            event.preventDefault(); event.stopPropagation();
            event.dataTransfer.dropEffect = "move";
            setRootDrop(false);
            const rect = event.currentTarget.getBoundingClientRect(), ratio = (event.clientY - rect.top) / rect.height;
            setDrop({ id: node.id, zone: isGroup && ratio > .25 && ratio < .75 ? "inside" : ratio < .5 ? "above" : "below" });
          }}
          onDrop={event => {
            event.preventDefault(); event.stopPropagation();
            try {
              const ids = JSON.parse(event.dataTransfer.getData("application/miliastra-layers"));
              if (!Array.isArray(ids) || !ids.every(id => typeof id === "string") || !drop) return;
              const siblings = childrenOf(roots, state.parentId), at = siblings.findIndex(n => n.id === node.id);
              onMove(ids, drop.zone === "inside" ? node.id : state.parentId,
                drop.zone === "inside" ? null : drop.zone === "below" ? node.id : siblings[at + 1]?.id ?? null);
            } catch { /* Ignore foreign drag payloads. */ }
            finally { endDrag(); }
          }}>
          {Array.from({ length: depth }, (_, i) => <span key={i} className="layer-indent-guide" style={{ left: 11 + i * 14 }} aria-hidden="true" />)}
          {isGroup ? <button className={`layer-icon-button layer-chevron${collapsed.has(node.id) ? "" : " is-expanded"}`}
            aria-label={`${t(collapsed.has(node.id) ? "groups.expand" : "groups.collapse")} ${name}`}
            onClick={() => setCollapsed(old => { const next = new Set(old); next.has(node.id) ? next.delete(node.id) : next.add(node.id); return next; })}>
            <LayerIcon name="chevron" size={12} />
          </button> : <span className="layer-chevron-spacer" aria-hidden="true" />}
          {renaming === node.id ? <input className="layer-rename-input" autoFocus defaultValue={name} aria-label={t("groups.rename")}
            onFocus={event => event.currentTarget.select()}
            onBlur={event => {
              if (!cancelRename.current) onPatch(node.id, { name: event.target.value.trim() || name });
              setRenaming(null);
            }}
            onKeyDown={event => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") { cancelRename.current = true; setRenaming(null); }
            }} /> :
            <button className="layer-tree-name" title={name} onClick={event => onSelect(node.id, event, order)}
              onDoubleClick={() => isGroup ? onEnter(node.id) : beginRename(node.id)}>
              <span className="layer-kind-icon"><LayerIcon name={isGroup ? collapsed.has(node.id) ? "folder" : "folderOpen" : elements.get(node.id)?.type ?? "other"} size={15} /></span>
              <span className="layer-title">{name}</span>
              {isGroup ? <small className="layer-count" title={count ? t("groups.count", { n: count }) : t("groups.emptyHint")}>
                {count || t("groups.empty")}
              </small> : null}
            </button>}
          {renaming !== node.id ? <div className="layer-row-actions">
            <button className="layer-icon-button" title={t("groups.rename")} aria-label={`${t("groups.rename")} ${name}`}
              onClick={() => beginRename(node.id)}><LayerIcon name="rename" size={13} /></button>
            <button className={`layer-icon-button${!state.visible ? " is-persistent" : ""}${node.visible && !state.visible ? " is-inherited" : ""}`}
              aria-label={`${t(node.visible ? "groups.hide" : "groups.show")} ${name}`} aria-pressed={!node.visible}
              title={node.visible && !state.visible ? t("groups.parentHidden") : t(node.visible ? "groups.hide" : "groups.show")}
              onClick={() => onPatch(node.id, { visible: !node.visible })}><LayerIcon name={state.visible ? "eye" : "eyeOff"} size={14} /></button>
            <button className={`layer-icon-button${state.locked ? " is-persistent" : ""}${state.locked && !node.locked ? " is-inherited" : ""}`}
              aria-label={`${t(node.locked ? "groups.unlock" : "groups.lock")} ${name}`} aria-pressed={node.locked}
              title={state.locked && !node.locked ? t("groups.parentLocked") : t(node.locked ? "groups.unlock" : "groups.lock")}
              onClick={() => onPatch(node.id, { locked: !node.locked })}><LayerIcon name={state.locked ? "lock" : "unlock"} size={13} /></button>
          </div> : null}
        </div>;
      })}
    </div>
    {dragging ? <div className={`layer-root-drop${rootDrop ? " is-over" : ""}`}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes("application/miliastra-layers")) return;
        event.preventDefault(); event.dataTransfer.dropEffect = "move"; setRootDrop(true); setDrop(null);
      }}
      onDragLeave={() => setRootDrop(false)}
      onDrop={event => {
        event.preventDefault();
        try {
          const ids = JSON.parse(event.dataTransfer.getData("application/miliastra-layers"));
          if (Array.isArray(ids) && ids.every(id => typeof id === "string")) onMove(ids, null, null);
        } catch { /* Ignore foreign drag payloads. */ }
        finally { endDrag(); }
      }}>
      <LayerIcon name="root" size={15} /><span>{t("groups.rootDrop")}</span>
    </div> : null}
  </div>;
}
