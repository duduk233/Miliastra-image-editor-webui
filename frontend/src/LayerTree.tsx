import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type UIEvent as ReactUIEvent
} from "react";
import {
  Activity,
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  ListFilter,
  ScanLine,
  Search,
  Sparkles,
  X
} from "lucide-react";
import type { SceneDocument, SceneElement } from "./App";
import { LayerIcon } from "./LayerIcon";
import { imageUrl } from "./imageLibrary";
import { useI18n } from "./i18n";
import {
  buildLayerRows,
  collapsedAncestors,
  createLayerDropContext,
  expandCollapsed,
  filterLayerRows,
  firstKnownSelection,
  indexLayerRows,
  layerGuideLeft,
  layerIndent,
  resolveLayerDrop,
  resolveRootDrop,
  toggleCollapsed,
  zoneForPointer,
  type DropZone,
  type LayerDropContext,
  type LayerFilter,
  type LayerRowMeta
} from "./layerTreeModel";
import "./layerTree.css";

type Modifiers = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };
type Props = {
  scene: SceneDocument;
  selected: Set<string>;
  onSelect(id: string, event: Modifiers, order: string[]): void;
  onEnter(id: string): void;
  onPatch(id: string, patch: { name?: string; visible?: boolean; locked?: boolean }): void;
  onMove(ids: string[], parent: string | null, before: string | null): void;
  active: boolean;
  hoveredId: string | null;
  onHover(id: string | null): void;
  onMenu(id: string, x: number, y: number): void;
  renameRequest: { id: string } | null;
  changedIds: ReadonlySet<string>;
  aiScope: string | null;
  resetKey: number;
  showChangesRequest: number;
};

const COPY = {
  zh: {
    search: "搜索图层",
    searchTitle: "按名称、类型、颜色、素材 ID 或文字搜索图层",
    searchPlaceholder: "搜索图层…",
    clearSearch: "清除搜索",
    filter: "筛选图层",
    all: "全部图层",
    group: "组",
    locked: "锁定",
    hidden: "隐藏",
    animated: "动画",
    masked: "蒙版",
    changed: "AI 变更",
    collapseAll: "全部折叠",
    expandAll: "全部展开",
    noMatches: "没有匹配的图层",
    layer: "图层",
    mask: "蒙版",
    animation: "动画绑定",
    aiChanged: "AI 最近修改",
    aiScope: "AI 工作范围",
    maskCount: (n: number) => `${n} 个蒙版`,
    empty: "暂无图层"
  },
  en: {
    search: "Search layers",
    searchTitle: "Search by name, type, color, asset ID or text",
    searchPlaceholder: "Search layers…",
    clearSearch: "Clear search",
    filter: "Filter layers",
    all: "All layers",
    group: "Groups",
    locked: "Locked",
    hidden: "Hidden",
    animated: "Animated",
    masked: "Masked",
    changed: "AI changes",
    collapseAll: "Collapse all",
    expandAll: "Expand all",
    noMatches: "No matching layers",
    layer: "Layer",
    mask: "Mask",
    animation: "Animation binding",
    aiChanged: "Recently changed by AI",
    aiScope: "AI working scope",
    maskCount: (n: number) => `${n} masked`,
    empty: "No layers yet"
  }
};

const FILTERS: LayerFilter[] = ["all", "group", "locked", "hidden", "animated", "masked", "changed"];
const SHAPE_TYPES = new Set(["ellipse", "rectangle", "triangle", "four_point_star", "five_point_star", "ring"]);

function filterLabel(filter: LayerFilter, labels: typeof COPY.zh): string {
  switch (filter) {
    case "group": return labels.group;
    case "locked": return labels.locked;
    case "hidden": return labels.hidden;
    case "animated": return labels.animated;
    case "masked": return labels.masked;
    case "changed": return labels.changed;
    default: return labels.all;
  }
}

function parseDragIds(event: ReactDragEvent<HTMLElement>): string[] {
  try {
    const ids = JSON.parse(event.dataTransfer.getData("application/miliastra-layers"));
    return Array.isArray(ids) && ids.every(id => typeof id === "string") ? ids : [];
  } catch {
    return [];
  }
}

function hasLayerPayload(event: ReactDragEvent<HTMLElement>): boolean {
  return event.dataTransfer.types.includes("application/miliastra-layers");
}

function shapeStyle(element: SceneElement): CSSProperties {
  if (element.type === "ring") return { borderColor: element.color };
  if (element.type === "textbox") {
    return {
      color: element.textBox?.textColor || element.color,
      background: element.textBox?.bgOpacity ? element.textBox.bgColor : "transparent"
    };
  }
  return { background: element.color };
}

function LayerThumb({ row, expanded }: { row: LayerRowMeta; expanded: boolean }) {
  const element = row.element;
  if (row.isGroup) {
    return <LayerIcon name={expanded ? "folderOpen" : "folder"} size={14} />;
  }
  if (!element) return <LayerIcon name="other" size={13} />;
  if (element.type === "textbox") {
    return <span className="lt-text-preview" style={shapeStyle(element)}>{row.textPreview || "T"}</span>;
  }
  if (element.type === "image" && element.imageAssetId) {
    return <img className="lt-image-preview" src={imageUrl(element.imageAssetId)} alt="" draggable={false} loading="lazy" decoding="async" />;
  }
  if (element.type === "prefab") return <LayerIcon name="prefab" size={13} />;
  if (SHAPE_TYPES.has(element.type)) {
    return <span className={`lt-shape lt-shape-${element.type}`} style={shapeStyle(element)} />;
  }
  return <LayerIcon name={element.type} size={13} />;
}

export function LayerTree({
  scene,
  selected,
  onSelect,
  onEnter,
  onPatch,
  onMove,
  active,
  hoveredId,
  onHover,
  onMenu,
  renameRequest,
  changedIds,
  aiScope,
  resetKey,
  showChangesRequest
}: Props) {
  const { lang, t } = useI18n();
  const labels = COPY[lang];
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LayerFilter>("all");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [searchCollapsed, setSearchCollapsed] = useState<Set<string>>(() => new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [rootDrop, setRootDrop] = useState(false);
  const [drop, setDrop] = useState<{ id: string; zone: DropZone; valid: boolean } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const cancelRename = useRef(false);
  const dragContextRef = useRef<LayerDropContext | null>(null);
  const expandTimerRef = useRef<{ id: string; timer: number } | null>(null);
  const savedScrollRef = useRef(0);
  const wasFilteringRef = useRef(false);
  const resetKeyRef = useRef(resetKey);
  const lastRenameRef = useRef<{ id: string } | null>(null);
  const lastShowChangesRef = useRef(showChangesRequest);
  const lastSelectedRef = useRef<Set<string> | null>(null);
  const pendingLocateRef = useRef<string | null>(null);
  const wasActiveRef = useRef(active);
  const lastActiveRef = useRef(active);

  const rows = useMemo(() => buildLayerRows(scene, {
    changedIds,
    aiScope,
    typeLabel: type => t(`shape.${type}`),
    groupLabel: labels.group,
    missingLabel: labels.layer
  }), [scene, changedIds, aiScope, labels.group, labels.layer, t]);

  const byId = useMemo(() => indexLayerRows(rows), [rows]);
  const groupIds = useMemo(() => rows.filter(row => row.isGroup).map(row => row.id), [rows]);
  const isFiltering = query.trim().length > 0 || filter !== "all";
  const activeCollapsed = isFiltering ? searchCollapsed : collapsed;
  const visibleRows = useMemo(() => filterLayerRows(rows, {
    query,
    filter,
    collapsed: activeCollapsed
  }), [rows, query, filter, activeCollapsed]);
  const visibleOrder = useMemo(() => visibleRows.map(row => row.id), [visibleRows]);
  const visibleIdSet = useMemo(() => new Set(visibleOrder), [visibleOrder]);
  const firstSelectedVisible = visibleRows.find(row => selected.has(row.id))?.id;
  const rovingId = focusId && visibleIdSet.has(focusId) ? focusId : firstSelectedVisible ?? visibleRows[0]?.id ?? null;
  const filterOptions = FILTERS.filter(item => item !== "changed" || changedIds.size > 0);

  useEffect(() => {
    if (resetKeyRef.current === resetKey) return;
    resetKeyRef.current = resetKey;
    setQuery("");
    setFilter("all");
    setCollapsed(new Set());
    setSearchCollapsed(new Set());
    setRenaming(null);
    setFocusId(null);
    setMenuOpen(false);
    setDragging(false);
    setDrop(null);
    setRootDrop(false);
    cancelRename.current = true;
    pendingLocateRef.current = null;
    savedScrollRef.current = 0;
    wasFilteringRef.current = false;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [resetKey]);

  useEffect(() => {
    if (filter === "changed" && changedIds.size === 0) setFilter("all");
  }, [filter, changedIds]);

  useEffect(() => {
    if (showChangesRequest === lastShowChangesRef.current) return;
    lastShowChangesRef.current = showChangesRequest;
    if (changedIds.size > 0) {
      captureUnfilteredScroll();
      setQuery("");
      setFilter("changed");
      setMenuOpen(false);
    }
  }, [showChangesRequest, changedIds.size]);

  useEffect(() => {
    if (wasActiveRef.current && !active) onHover(null);
    wasActiveRef.current = active;
    if (!active) {
      setMenuOpen(false);
      setRenaming(null);
      cancelRename.current = true;
    }
  }, [active, onHover]);

  useEffect(() => {
    if (!renameRequest) return;
    if (lastRenameRef.current === renameRequest) return;
    lastRenameRef.current = renameRequest;
    if (!active) return;
    beginRename(renameRequest.id);
  }, [renameRequest, active, byId]);

  useLayoutEffect(() => {
    if (lastSelectedRef.current === selected) return;
    lastSelectedRef.current = selected;
    const target = firstKnownSelection(rows, selected);
    pendingLocateRef.current = target;
  }, [selected, rows]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (isFiltering && !wasFilteringRef.current) {
      // savedScrollRef is fed by onScroll while unfiltered. Reading scrollTop
      // here would already be the clamped value caused by the shorter result list.
      element.scrollTop = 0;
    } else if (!isFiltering && wasFilteringRef.current) {
      element.scrollTop = savedScrollRef.current;
    }
    wasFilteringRef.current = isFiltering;
  }, [isFiltering]);

  useLayoutEffect(() => {
    const wasActive = lastActiveRef.current;
    lastActiveRef.current = active;
    if (!wasActive && active && !isFiltering) {
      const element = scrollRef.current;
      if (element) element.scrollTop = savedScrollRef.current;
    }
  }, [active, isFiltering]);

  useLayoutEffect(() => {
    if (!active) return;
    const id = pendingLocateRef.current;
    if (!id) return;
    if (!byId.has(id)) {
      pendingLocateRef.current = null;
      return;
    }
    if (!visibleIdSet.has(id)) {
      const expand = collapsedAncestors(rows, [id], collapsed);
      const searchExpand = isFiltering ? collapsedAncestors(rows, [id], searchCollapsed) : [];
      if (expand.length) setCollapsed(previous => expandCollapsed(previous, expand));
      if (searchExpand.length) setSearchCollapsed(previous => expandCollapsed(previous, searchExpand));
      if (expand.length || searchExpand.length) return;
      if (isFiltering) {
        const unfiltered = filterLayerRows(rows, { query, filter, collapsed: new Set() });
        if (!unfiltered.some(row => row.id === id)) {
          setQuery("");
          setFilter("all");
          return;
        }
      }
      return;
    }
    pendingLocateRef.current = null;
    scrollRowIntoView(id);
  }, [active, byId, collapsed, filter, isFiltering, query, rows, searchCollapsed, selected, visibleIdSet]);

  useEffect(() => {
    if (isFiltering) return;
    setSearchCollapsed(previous => previous.size ? new Set() : previous);
  }, [isFiltering]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => {
      if (!filterRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMenuOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [menuOpen]);

  useEffect(() => () => {
    if (expandTimerRef.current) window.clearTimeout(expandTimerRef.current.timer);
  }, []);

  function clearExpandTimer(id?: string) {
    const current = expandTimerRef.current;
    if (!current || (id !== undefined && current.id !== id)) return;
    window.clearTimeout(current.timer);
    expandTimerRef.current = null;
  }

  function scheduleExpand(id: string) {
    if (expandTimerRef.current?.id === id) return;
    clearExpandTimer();
    const setTarget = isFiltering ? setSearchCollapsed : setCollapsed;
    const timer = window.setTimeout(() => {
      expandTimerRef.current = null;
      setTarget(previous => expandCollapsed(previous, [id]));
    }, 650);
    expandTimerRef.current = { id, timer };
  }

  function beginRename(id: string) {
    if (!active || !byId.has(id)) return;
    const expand = collapsedAncestors(rows, [id], collapsed);
    if (expand.length) setCollapsed(previous => expandCollapsed(previous, expand));
    if (isFiltering) {
      const unfiltered = filterLayerRows(rows, { query, filter, collapsed: new Set() });
      if (!unfiltered.some(row => row.id === id)) {
        setQuery("");
        setFilter("all");
      } else {
        const searchExpand = collapsedAncestors(rows, [id], searchCollapsed);
        if (searchExpand.length) setSearchCollapsed(previous => expandCollapsed(previous, searchExpand));
      }
    }
    pendingLocateRef.current = id;
    cancelRename.current = false;
    setRenaming(id);
    setFocusId(id);
  }

  function toggleCollapse(id: string) {
    if (isFiltering) setSearchCollapsed(previous => toggleCollapsed(previous, id));
    else setCollapsed(previous => toggleCollapsed(previous, id));
  }

  function collapseAll() {
    if (!groupIds.length) return;
    if (isFiltering) setSearchCollapsed(new Set(groupIds));
    else setCollapsed(new Set(groupIds));
  }

  function expandAll() {
    if (isFiltering) setSearchCollapsed(new Set());
    else setCollapsed(new Set());
  }

  function scrollRowIntoView(id: string) {
    const scroller = scrollRef.current;
    const row = rowRefs.current.get(id);
    if (!scroller || !row) return;
    const scrollRect = scroller.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const margin = 4;
    if (rowRect.top < scrollRect.top + margin) {
      scroller.scrollTop -= scrollRect.top + margin - rowRect.top;
    } else if (rowRect.bottom > scrollRect.bottom - margin) {
      scroller.scrollTop += rowRect.bottom - (scrollRect.bottom - margin);
    }
  }

  function captureUnfilteredScroll() {
    const element = scrollRef.current;
    if (active && !isFiltering && element) savedScrollRef.current = element.scrollTop;
  }

  function handleListScroll(event: ReactUIEvent<HTMLDivElement>) {
    if (active && !isFiltering) savedScrollRef.current = event.currentTarget.scrollTop;
  }

  function focusRow(id: string) {
    setFocusId(id);
    rowRefs.current.get(id)?.focus({ preventScroll: true });
    scrollRowIntoView(id);
  }

  function openMenu(id: string, x?: number, y?: number) {
    const element = rowRefs.current.get(id);
    if (!element) return;
    const rect = element.getBoundingClientRect();
    setFocusId(id);
    onMenu(id, x ?? Math.round(rect.right - 4), y ?? Math.round(rect.bottom - 2));
  }

  function selectRow(id: string, event: Modifiers) {
    setFocusId(id);
    onSelect(id, event, visibleOrder);
  }

  function handleTreeKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true'], .lt-searchbar")) return;
    const currentId = rovingId;
    if (!currentId) return;
    const row = byId.get(currentId);
    if (!row) return;
    const index = visibleRows.findIndex(item => item.id === currentId);
    const collapsedSet = isFiltering ? searchCollapsed : collapsed;
    const onButton = Boolean(target.closest("button"));
    let handled = true;

    switch (event.key) {
      case "ArrowDown":
        if (visibleRows[index + 1]) focusRow(visibleRows[index + 1].id);
        break;
      case "ArrowUp":
        if (visibleRows[index - 1]) focusRow(visibleRows[index - 1].id);
        break;
      case "Home":
        if (visibleRows[0]) focusRow(visibleRows[0].id);
        break;
      case "End":
        if (visibleRows[visibleRows.length - 1]) focusRow(visibleRows[visibleRows.length - 1].id);
        break;
      case "ArrowRight": {
        if (!row.isGroup) break;
        if (collapsedSet.has(row.id)) toggleCollapse(row.id);
        else if (visibleRows[index + 1]?.depth === row.depth + 1) focusRow(visibleRows[index + 1].id);
        break;
      }
      case "ArrowLeft": {
        if (row.isGroup && !collapsedSet.has(row.id)) {
          toggleCollapse(row.id);
          break;
        }
        if (row.parentId && visibleIdSet.has(row.parentId)) focusRow(row.parentId);
        break;
      }
      case "F2":
        beginRename(row.id);
        break;
      case "ContextMenu":
      case "F10":
        if (event.key === "F10" && !event.shiftKey) {
          handled = false;
          break;
        }
        openMenu(row.id);
        break;
      case "Enter":
      case " ":
        if (onButton) {
          handled = false;
          break;
        }
        selectRow(row.id, event);
        break;
      default:
        handled = false;
    }

    if (!handled) return;
    event.preventDefault();
    event.stopPropagation();
  }

  function handleSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (menuOpen) setMenuOpen(false);
      else if (query) setQuery("");
      else event.currentTarget.blur();
      return;
    }
    if (event.key === "ArrowDown" && visibleRows.length) {
      event.preventDefault();
      event.stopPropagation();
      focusRow(visibleRows[0].id);
    }
  }

  function startDrag(event: ReactDragEvent<HTMLDivElement>, id: string) {
    if (!active) return;
    const ids = (selected.has(id) ? [...selected] : [id]).filter(value => byId.has(value));
    const context = createLayerDropContext(rows, ids);
    if (context.invalid) return;
    dragContextRef.current = context;
    try {
      event.dataTransfer.setData("application/miliastra-layers", JSON.stringify(ids));
      event.dataTransfer.effectAllowed = "move";
    } catch {
      // A foreign or locked-down drag session can reject custom payloads.
    }
    setDragging(true);
    setRootDrop(false);
    setDrop(null);
  }

  function handleDragOver(event: ReactDragEvent<HTMLDivElement>, row: LayerRowMeta) {
    if (!dragContextRef.current && !hasLayerPayload(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const zone = zoneForPointer(event.clientY, rect.top, rect.height, row.isGroup);
    const result = dragContextRef.current
      ? resolveLayerDrop(dragContextRef.current, row.id, zone)
      : { valid: true };
    const valid = result.valid;
    setDrop(previous => previous?.id === row.id && previous.zone === zone && previous.valid === valid
      ? previous
      : { id: row.id, zone, valid });
    setRootDrop(false);
    event.dataTransfer.dropEffect = valid ? "move" : "none";
    const collapsedSet = isFiltering ? searchCollapsed : collapsed;
    if (row.isGroup && zone === "inside" && valid && collapsedSet.has(row.id)) scheduleExpand(row.id);
    else clearExpandTimer(row.id);
  }

  function handleDragLeave(event: ReactDragEvent<HTMLDivElement>, id: string) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    clearExpandTimer(id);
  }

  function handleDrop(event: ReactDragEvent<HTMLDivElement>, row: LayerRowMeta) {
    event.preventDefault();
    event.stopPropagation();
    const ids = parseDragIds(event);
    if (ids.length) {
      const context = dragContextRef.current ?? createLayerDropContext(rows, ids);
      const rect = event.currentTarget.getBoundingClientRect();
      const zone = zoneForPointer(event.clientY, rect.top, rect.height, row.isGroup);
      const result = resolveLayerDrop(context, row.id, zone);
      if (result.valid) onMove(ids, result.parentId, result.beforeId);
    }
    endDrag();
  }

  function endDrag() {
    clearExpandTimer();
    dragContextRef.current = null;
    setDragging(false);
    setRootDrop(false);
    setDrop(null);
  }

  function handleEdgeScroll(event: ReactDragEvent<HTMLDivElement>) {
    if (!dragContextRef.current || !scrollRef.current) return;
    const element = scrollRef.current;
    const rect = element.getBoundingClientRect();
    const edge = 28;
    if (event.clientY < rect.top + edge) element.scrollTop = Math.max(0, element.scrollTop - 14);
    else if (event.clientY > rect.bottom - edge) element.scrollTop = Math.min(element.scrollHeight, element.scrollTop + 14);
  }

  function beginMenuKey(event: ReactMouseEvent<HTMLDivElement>, id: string) {
    event.preventDefault();
    event.stopPropagation();
    setFocusId(id);
    onMenu(id, event.clientX, event.clientY);
  }

  const canCollapse = groupIds.length > 0;
  const focusRenameInput = useCallback((element: HTMLInputElement | null) => {
    if (!element || !active || document.activeElement === element) return;
    element.focus({ preventScroll: true });
    element.select();
  }, [active]);

  return <div className="layer-tree-widget" onKeyDown={handleTreeKeyDown}
    onDragEnd={endDrag} onMouseLeave={() => onHover(null)}
    onDragLeave={event => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      setDrop(null);
      setRootDrop(false);
      clearExpandTimer();
    }}>
    <div className="lt-searchbar" role="search">
      <label className="lt-search-field" title={labels.searchTitle}>
        <Search size={13} aria-hidden="true" />
        <input value={query} onChange={event => { captureUnfilteredScroll(); setQuery(event.target.value); }}
          onKeyDown={handleSearchKeyDown}
          placeholder={labels.searchPlaceholder} aria-label={labels.search}
          spellCheck={false} autoComplete="off" />
        {query ? <button type="button" className="lt-search-clear" title={labels.clearSearch} aria-label={labels.clearSearch}
          onClick={() => setQuery("")}><X size={12} /></button> : null}
      </label>
      <div className="lt-filter" ref={filterRef}>
        <button type="button" className={`lt-tool${filter !== "all" ? " is-active" : ""}`}
          title={filter === "all" ? labels.filter : `${labels.filter}: ${filterLabel(filter, labels)}`}
          aria-label={labels.filter} aria-haspopup="menu" aria-expanded={menuOpen}
          onClick={() => setMenuOpen(value => !value)}><ListFilter size={13} /></button>
        {menuOpen ? <div className="lt-filter-menu" role="menu" aria-label={labels.filter}>
          {filterOptions.map(item => <button key={item} type="button" role="menuitemradio"
            aria-checked={filter === item} className="lt-filter-item"
            onClick={() => { captureUnfilteredScroll(); setFilter(item); setMenuOpen(false); }}>
            <span className="lt-filter-check">{filter === item ? <Check size={12} /> : null}</span>
            <span>{filterLabel(item, labels)}</span>
          </button>)}
        </div> : null}
      </div>
      <button type="button" className="lt-tool" title={labels.collapseAll} aria-label={labels.collapseAll}
        disabled={!canCollapse} onClick={collapseAll}><ChevronsDownUp size={13} /></button>
      <button type="button" className="lt-tool" title={labels.expandAll} aria-label={labels.expandAll}
        disabled={!canCollapse} onClick={expandAll}><ChevronsUpDown size={13} /></button>
    </div>

    <div ref={scrollRef} className="panel-scroll layers-panel-scroll layer-tree-scroll"
      onScroll={handleListScroll} onDragOverCapture={handleEdgeScroll}>
      {rows.length === 0 ? <div className="lt-empty">
        <strong>{t("layers.empty.title")}</strong>
        <span>{labels.empty}</span>
      </div> : visibleRows.length === 0 ? <div className="lt-no-match">{labels.noMatches}</div> : (
        <div className="layer-tree" role="tree" aria-label={t("tab.layers")} aria-multiselectable="true">
          {visibleRows.map(row => {
            const isGroup = row.isGroup;
            const expanded = !(isFiltering ? searchCollapsed : collapsed).has(row.id);
            const isDropTarget = drop?.id === row.id;
            const hasStatus = !row.visible || row.locked;
            const status = [
              row.maskCount > 0 ? labels.mask : "",
              row.animated ? labels.animation : "",
              row.changed ? labels.aiChanged : ""
            ].filter(Boolean);
            const typeTitle = isGroup ? labels.group : row.element ? t(`shape.${row.element.type}`) : labels.layer;
            const title = `${row.name} · ${typeTitle}${row.element?.imageAssetId ? ` · ${row.element.imageAssetId}` : ""}${status.length ? ` · ${status.join(" · ")}` : ""}`;
            const className = [
              "layer-tree-row",
              isGroup ? "is-group" : "",
              selected.has(row.id) ? "selected" : "",
              !row.visible ? "layer-hidden" : "",
              hasStatus ? "has-layer-status" : "",
              hoveredId === row.id ? "is-hovered" : "",
              isDropTarget ? "is-drop-target" : "",
              isDropTarget && !drop.valid ? "is-drop-invalid" : "",
              isDropTarget && drop.valid ? `drop-${drop.zone}` : ""
            ].filter(Boolean).join(" ");

            return <div key={row.id} role="treeitem" aria-level={row.depth + 1}
              aria-selected={selected.has(row.id)} aria-expanded={isGroup ? expanded : undefined}
              className={className} data-layer-id={row.id} data-layer-kind={isGroup ? "group" : "element"}
              style={{ "--lt-indent": `${layerIndent(row.depth)}px` } as CSSProperties}
              tabIndex={active ? (rovingId === row.id ? 0 : -1) : -1}
              draggable={active && renaming !== row.id}
              title={title}
              ref={element => {
                if (element) rowRefs.current.set(row.id, element);
                else rowRefs.current.delete(row.id);
              }}
              onFocus={() => setFocusId(row.id)}
              onClick={event => {
                if (event.defaultPrevented) return;
                event.currentTarget.focus({ preventScroll: true });
                selectRow(row.id, event);
              }}
              onDoubleClick={() => isGroup ? onEnter(row.id) : beginRename(row.id)}
              onContextMenu={event => beginMenuKey(event, row.id)}
              onMouseEnter={() => onHover(row.id)}
              onDragStart={event => startDrag(event, row.id)}
              onDragOver={event => handleDragOver(event, row)}
              onDragLeave={event => handleDragLeave(event, row.id)}
              onDrop={event => handleDrop(event, row)}>
              {Array.from({ length: Math.min(row.depth, 10) }, (_, level) =>
                <span key={level} className="layer-indent-guide" style={{ left: layerGuideLeft(level) }} aria-hidden="true" />)}
              {isGroup ? <button type="button" tabIndex={-1}
                className={`layer-icon-button layer-chevron${expanded ? " is-expanded" : ""}`}
                aria-label={`${t(expanded ? "groups.collapse" : "groups.expand")} ${row.name}`}
                onClick={event => { event.stopPropagation(); toggleCollapse(row.id); }}
                onDoubleClick={event => event.stopPropagation()}>
                <LayerIcon name="chevron" size={12} />
              </button> : <span className="layer-chevron-spacer" aria-hidden="true" />}

              <span className={`lt-thumb${isGroup ? " is-group" : ""}`}>
                <LayerThumb row={row} expanded={expanded} />
              </span>

              {renaming === row.id ? <input className="layer-rename-input" ref={focusRenameInput} defaultValue={row.name}
                aria-label={t("groups.rename")}
                onFocus={event => event.currentTarget.select()}
                onMouseDown={event => event.stopPropagation()}
                onClick={event => event.stopPropagation()}
                onDoubleClick={event => event.stopPropagation()}
                onDragStart={event => event.stopPropagation()}
                onBlur={event => {
                  if (!cancelRename.current) {
                    const value = event.target.value.trim();
                    if (value && value !== row.name) onPatch(row.id, { name: value });
                  }
                  cancelRename.current = false;
                  setRenaming(null);
                }}
                onKeyDown={event => {
                  event.stopPropagation();
                  if (event.key === "Enter") event.currentTarget.blur();
                  if (event.key === "Escape") {
                    cancelRename.current = true;
                    setRenaming(null);
                  }
                }} /> : <span className="layer-tree-name">
                <span className="layer-title">{row.name}</span>
                {isGroup ? <small className="layer-count"
                  title={row.count ? t("groups.count", { n: row.count }) : t("groups.emptyHint")}>
                  {row.count || t("groups.empty")}
                </small> : null}
                <span className="lt-flags">
                  {row.maskCount > 0 ? <span className="lt-flag lt-flag-mask"
                    title={isGroup ? labels.maskCount(row.maskCount) : labels.mask}>
                    <ScanLine size={11} />{isGroup && row.maskCount > 1 ? <small>{row.maskCount}</small> : null}
                  </span> : null}
                  {row.animated ? <span className="lt-flag lt-flag-animated" title={labels.animation}><Activity size={11} /></span> : null}
                  {row.changed ? <span className="lt-flag lt-flag-changed" title={labels.aiChanged}><Sparkles size={11} /></span> : null}
                  {row.aiScope ? <span className="lt-ai-scope" title={labels.aiScope}><Sparkles size={9} /><span>AI</span></span> : null}
                </span>
              </span>}

              {renaming !== row.id ? <div className="layer-row-actions"
                onClick={event => event.stopPropagation()}
                onDoubleClick={event => event.stopPropagation()}>
                <button type="button" className="layer-icon-button" title={t("groups.rename")}
                  aria-label={`${t("groups.rename")} ${row.name}`}
                  onClick={() => beginRename(row.id)}><LayerIcon name="rename" size={13} /></button>
                <button type="button" className={`layer-icon-button${!row.visible ? " is-persistent" : ""}${row.ownVisible && !row.visible ? " is-inherited" : ""}`}
                  aria-label={`${t(row.ownVisible ? "groups.hide" : "groups.show")} ${row.name}`} aria-pressed={!row.ownVisible}
                  title={row.ownVisible && !row.visible ? t("groups.parentHidden") : t(row.ownVisible ? "groups.hide" : "groups.show")}
                  onClick={() => onPatch(row.id, { visible: !row.ownVisible })}><LayerIcon name={row.visible ? "eye" : "eyeOff"} size={14} /></button>
                <button type="button" className={`layer-icon-button${row.locked ? " is-persistent" : ""}${row.locked && !row.ownLocked ? " is-inherited" : ""}`}
                  aria-label={`${t(row.ownLocked ? "groups.unlock" : "groups.lock")} ${row.name}`} aria-pressed={row.ownLocked}
                  title={row.locked && !row.ownLocked ? t("groups.parentLocked") : t(row.ownLocked ? "groups.unlock" : "groups.lock")}
                  onClick={() => onPatch(row.id, { locked: !row.ownLocked })}><LayerIcon name={row.ownLocked ? "lock" : "unlock"} size={13} /></button>
              </div> : null}
            </div>;
          })}
        </div>
      )}
      {dragging ? <div className={`layer-root-drop${rootDrop ? " is-over" : ""}`}
        onDragOver={event => {
          if (!dragContextRef.current && !hasLayerPayload(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = dragContextRef.current
            ? resolveRootDrop(dragContextRef.current).valid ? "move" : "none"
            : "move";
          setRootDrop(true);
          setDrop(null);
          clearExpandTimer();
        }}
        onDragLeave={() => setRootDrop(false)}
        onDrop={event => {
          event.preventDefault();
          const ids = parseDragIds(event);
          if (ids.length) {
            const context = dragContextRef.current ?? createLayerDropContext(rows, ids);
            if (resolveRootDrop(context).valid) onMove(ids, null, null);
          }
          endDrag();
        }}>
        <LayerIcon name="root" size={15} /><span>{t("groups.rootDrop")}</span>
      </div> : null}
    </div>
  </div>;
}
