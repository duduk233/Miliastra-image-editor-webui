import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { registerEditorTools, WEBMCP_GUIDE_URL, type AiEditChange, type EditorBridge, type ElementPatch, type ElementUpdate, type RevertLayerEdit } from "./webmcp";
import { createSceneDraft } from './sceneDraft';
import { sameValue } from './sameValue';
import { DEFAULT_TEXTBOX, textBoxOf, parseRichText } from './textBox';
import { computeCrop } from './renderPreviewGeometry';
export { DEFAULT_TEXTBOX } from './textBox';
import SpinePanel from './SpinePanel';
import { compileSpine, inspectPoses, poseLayers, poseStyle, sampleSpine, scaleMotion, type Clip, type SpineMotion } from './spineMotion';
import { useI18n } from "./i18n";
import { PrefabLibraryPanel } from "./PrefabLibraryPanel";
import { PrefabSprite } from "./PrefabSprite";
import { SlicedSprite } from "./SlicedSprite";
import { defaultLibraryImageSize, normalizeImageElement, resolveImageType, type ImageType } from "./imageStretch";
import { ImageTypeSelect, LibraryAssetThumbnail } from "./ImageAssetControls";
import { defaultPrefabVariable, getPrefabInfo, PrefabLookupError, validPrefabVariable, type PrefabInfo } from "./prefabLibrary";
import { recordAddedPrefabs } from "./prefabHistory";
import { rotationCss, unprojectVector } from "./rotation";
import { LuaMaskInspector } from "./LuaMaskInspector";
import { LuaMaskPreview } from "./LuaMaskPreview";
import { fillActive, luaMaskActive, luaMaskOf, scaleLuaMask, type LuaMask } from "./luaMask";
import { clickSelection, editableTarget, intersectsSelection, selectionBounds, selectionRect, translateSelection, type SelectionRect } from "./editorSelection";
import { canvasSelectionTarget, childrenOf, cloneLayers, copyLayers, elementLayer, groupLayers, insertionTarget, insertLayers, layerIndex, layersOf, moveLayers, normalizeSceneLayers, patchLayer, removeLayers, reorderLayers, rootSelection, selectedLeafIds, sortLayersByElements, ungroupLayers, visibleElements, type LayerNode, type SceneFragment } from "./sceneLayers";
import { LayerTree } from "./LayerTree";
import { LayerAlignment } from './LayerAlignment';
import { LayerMenu, type LayerMenuAt } from './LayerMenu';
import { AiScopeStrip, LayerDialog, LayerReview } from './LayerReview';
import { createReviewStore } from './artReview';
import { ArtReviewPanel, ReviewButton, type ReviewPosition } from './ArtReviewPanel';
import { layerInScope, layerSelection, layersAtPoint, nextHit, toggleLayerFlag, type LayerFlag } from './layerInteraction';
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, ChevronRight, Copy, CopyPlus, Eye, EyeOff,
  FolderPlus, Group, LocateFixed, Lock, LockOpen, MoreHorizontal, ClipboardPaste, Scan, Sparkles, Trash2, Ungroup, X } from 'lucide-react';
import './layerWorkspace.css';
import { ShortcutHelp } from "./ShortcutHelp";
import {
  assetMaskUrl,
  DEFAULT_BACKDROP_URL,
  filterLibraryAssetIds,
  getCachedLibraryCatalog,
  loadLibraryCatalog,
  loadSpriteMeta,
  readMetaCache,
  subscribeLibraryCatalog,
  type LibraryCatalogState,
  type LibraryGroup,
  type LibraryTone,
  type LibraryToneBucket,
  type SpriteMeta
} from "./imageLibrary";

/** 网格每批渲染数量，滚动到底部再追加一批。 */
const ASSET_PAGE_SIZE = 24;
/** 画布透明哨兵值，与后端 TRANSPARENT_BACKGROUND 对应 */
const TRANSPARENT_BACKGROUND = "transparent";
/** 素材拖入画布时的初始尺寸：元数据缺失时的兜底边长（96px） */
const DEFAULT_ASSET_SIZE = 96;
/** 透明画布棋盘格的屏幕像素边长（一个明暗循环 = 2 格；画布按 zoom 缩放，反算回元素坐标保证视觉恒定） */
const CHECKER_CELL_PX = 16;

function checkerBackground(zoom: number) {
  const cell = CHECKER_CELL_PX / (zoom || 1);
  const half = cell / 2;
  return {
    backgroundSize: `${cell}px ${cell}px`,
    backgroundPosition: `0 0, ${half}px ${half}px`
  };
}

/** 查看背景 → 画布的 background CSS（棋盘格沿用透明指示样式） */
function viewBackgroundCss(background: CanvasViewBackground, zoom: number): React.CSSProperties {
  if (background.kind === "checker") return checkerBackground(zoom);
  if (background.kind === "image") return { background: `url("${background.src}") center / cover no-repeat` };
  return { background: background.color };
}

/**
 * 画布查看背景：仅是编辑器的渲染偏好（localStorage 持久化，不进场景文档）。
 * 导出恒为透明底；需要实底请用满画布矩形图元。
 */
export type CanvasViewBackground =
  | { kind: "color"; color: string }
  | { kind: "image"; src: string }
  | { kind: "checker" };

const CANVAS_VIEW_BG_KEY = "miliastra-canvas-view-bg";
/**
 * 默认浅绿（取自界面主题 --accent-soft，与绿灰风格同色系）：
 * 比工作面 --canvas-bg 更绿、和白色图元也能分开，不会像深绿那样压住画面
 */
const DEFAULT_VIEW_BG_COLOR = "#ccebdc";

function isColorHex(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

/** 背景图 src 允许内嵌 dataURL（用户上传）或远端地址（默认背景图） */
function isImageSrc(value: unknown): value is string {
  return typeof value === "string" && (value.startsWith("data:image/") || /^https?:\/\//i.test(value));
}

function loadCanvasViewBackground(): CanvasViewBackground {
  try {
    const parsed = JSON.parse(localStorage.getItem(CANVAS_VIEW_BG_KEY) || "");
    if (parsed && typeof parsed === "object") {
      if (parsed.kind === "checker") return { kind: "checker" };
      if (parsed.kind === "color" && isColorHex(parsed.color)) {
        return { kind: "color", color: parsed.color.toLowerCase() };
      }
      if (parsed.kind === "image" && isImageSrc(parsed.src)) {
        return { kind: "image", src: parsed.src };
      }
    }
  } catch {
    // 存储不可用或数据损坏时回落默认
  }
  return { kind: "color", color: DEFAULT_VIEW_BG_COLOR };
}

function persistCanvasViewBackground(background: CanvasViewBackground) {
  try {
    localStorage.setItem(CANVAS_VIEW_BG_KEY, JSON.stringify(background));
  } catch {
    // dataURL 图片超出 localStorage 配额时仅会话内生效
  }
}

export type ShapeType =
  | "ellipse"
  | "rectangle"
  | "triangle"
  | "four_point_star"
  | "five_point_star"
  | "ring"
  | "textbox"
  | "image"
  | "prefab"
  | "other";

export type AlignH = "left" | "center" | "right";
export type AlignV = "top" | "middle" | "bottom";
export type AnchorType = "center" | "custom";

export type TextBoxSettings = {
  text: string;
  fontSize: number;
  autoSize: boolean;
  minFontSize: number;
  textColor: string;
  textOpacity: number;
  bgColor: string;
  bgOpacity: number;
  outlineEnabled: boolean;
  outlineColor: string;
  outlineOpacity: number;
  alignH: AlignH;
  alignV: AlignV;
  anchorType: AnchorType;
  visible: boolean;
  scaleX: number;
  scaleY: number;
  anchorMinX: number;
  anchorMinY: number;
  anchorMaxX: number;
  anchorMaxY: number;
  pivotX: number;
  pivotY: number;
};

export type SourceType = "json" | "css" | "svg" | "lua";
type LeftTab = "layers" | "library" | "import";
type RightTab = "props" | "code";
type PreviewTab = "json" | "css" | "svg" | "lua";

export type SceneElement = {
  id: string;
  name: string;
  type: ShapeType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  rotationX?: number;
  rotationY?: number;
  color: string;
  opacity: number;
  zIndex: number;
  isBackground: boolean;
  textBox?: TextBoxSettings;
  /** type === "image" 时生效：素材库 sprite id */
  imageAssetId?: number;
  /** 单色素材可染色，彩色素材忽略 color */
  imageTint?: boolean;
  imageType?: ImageType;
  /** Catalog Prefab ID used for preview and the script-local Lua ID configuration. */
  prefabId?: number;
  prefabVariable?: string;
  luaMask?: LuaMask | null;
};

type LibraryCategory = {
  key: string;
  label: string;
  supported: boolean;
};

type SavedLibraryItem = {
  id: string;
  name: string;
  category: string;
  element?: SceneElement;
  layer?: LayerNode;
  group?: SceneFragment;
};

type LibraryBaseShapePreset = {
  type: ShapeType;
  color: string;
  width: number;
  height: number;
};

type SceneLibrary = {
  activeCategory: string;
  categories: LibraryCategory[];
  baseShapePresets: LibraryBaseShapePreset[];
  savedItems: SavedLibraryItem[];
};

export type CanvasMask = {
  /** 遮罩中心的组内偏移（导出 GIA 时 y 轴向上） */
  x: number;
  y: number;
  /** null 表示跟随画布尺寸 */
  width: number | null;
  height: number | null;
  shapeType: 1 | 2;
  enabled: boolean;
  /** 是否在编辑器画布上叠加遮罩预览（仅前端，不影响导出） */
  previewOnCanvas: boolean;
};

export type SceneDocument = {
  spine?: SpineMotion | null;
  canvas: {
    width: number;
    height: number;
    background: string;
    mask?: CanvasMask;
  };
  elements: SceneElement[];
  layers?: LayerNode[];
  meta: {
    sourceType: "json" | "css" | "svg" | "lua" | "editor";
    sourceName: string;
    warnings: string[];
  };
  library: SceneLibrary;
};

const DEFAULT_CANVAS_MASK: CanvasMask = {
  x: 0,
  y: 0,
  width: null,
  height: null,
  shapeType: 1,
  enabled: true,
  previewOnCanvas: false
};

function canvasMaskOf(canvas: SceneDocument["canvas"]): CanvasMask {
  return { ...DEFAULT_CANVAS_MASK, ...(canvas.mask ?? {}) };
}

function scaleCanvasMask(canvas: SceneDocument["canvas"], factor: number): CanvasMask {
  const mask = canvasMaskOf(canvas);
  const scale = (value: number) => Math.round(value * factor * 100) / 100;
  return {
    ...mask,
    x: scale(mask.x),
    y: scale(mask.y),
    width: mask.width == null ? null : Math.max(1, scale(mask.width)),
    height: mask.height == null ? null : Math.max(1, scale(mask.height))
  };
}

const NO_CHANGED_LAYERS = new Set<string>();

type InteractionState =
  | {
      kind: "pan";
      startX: number;
      startY: number;
      scrollLeft: number;
      scrollTop: number;
    }
  | {
      kind: "shape";
      ids: string[];
      startX: number;
      startY: number;
      source: SceneElement[];
      bounds: SelectionRect;
      pendingCopy?: {ids:string[]; x:number; y:number; hit:string|null};
    }
  | {
      kind: "marquee";
      startX: number; startY: number;
      origin: { x: number; y: number };
      initial: string[];
      additive: boolean;
    }
  | {
      kind: "resize";
      id: string;
      centerX: number;
      centerY: number;
      rotation: number;
      rotationX: number;
      rotationY: number;
    }
  | {
      kind: "rotate";
      id: string;
      centerX: number;
      centerY: number;
      baseRotation: number;
      rotationX: number;
      rotationY: number;
      startAngle: number;
    }
  | null;

type SnapConfig = {
  enabled: boolean;
  gridSize: number;
  snapToElements: boolean;
  angleStep: number;
};

type GuideLine = {
  orientation: "vertical" | "horizontal";
  position: number;
};

const DEFAULT_SNAP_CONFIG: SnapConfig = {
  enabled: true,
  gridSize: 0,
  snapToElements: true,
  angleStep: 0
};

const TOUR_SEEN_KEY = "miliastra-editor-tour-seen";
type HelpPage = "welcome" | "start" | "shortcuts";

const libraryCategories: LibraryCategory[] = [
  { key: "function-icon-mono", label: "功能图标-单色", supported: false },
  { key: "function-icon-color", label: "功能图标-彩色", supported: false },
  { key: "gameplay-icon-mono", label: "玩法图标-单色", supported: false },
  { key: "gameplay-icon-color", label: "玩法图标-彩色", supported: false },
  { key: "ornament-mono", label: "装饰图案-单色", supported: false },
  { key: "ornament-color", label: "装饰图案-彩色", supported: false },
  { key: "floor-mono", label: "地板-单色", supported: false },
  { key: "floor-color", label: "地板-彩色", supported: false },
  { key: "basic-shape", label: "基础形状", supported: true },
  { key: "divider", label: "分割线", supported: false },
  { key: "skill-talent", label: "技能天赋", supported: false },
  { key: "special-character", label: "特殊字符", supported: false },
  { key: "item", label: "道具", supported: false },
  { key: "creation", label: "造物", supported: false }
];

const EMPTY_SCENE = (): SceneDocument => ({
  canvas: {
    width: 300,
    height: 300,
    background: TRANSPARENT_BACKGROUND,
    mask: { ...DEFAULT_CANVAS_MASK }
  },
  elements: [],
  meta: {
    sourceType: "editor",
    sourceName: "",
    warnings: []
  },
  library: {
    activeCategory: "basic-shape",
    categories: libraryCategories,
    baseShapePresets: defaultBaseShapePresets,
    savedItems: []
  }
});

const previewLabels: Record<PreviewTab, string> = {
  json: "JSON",
  css: "CSS",
  svg: "SVG",
  lua: "Lua"
};

const defaultBaseShapePresets: LibraryBaseShapePreset[] = [
  { type: "ellipse", color: "#0f766e", width: 88, height: 88 },
  { type: "rectangle", color: "#c2410c", width: 102, height: 70 },
  { type: "triangle", color: "#7c3aed", width: 96, height: 86 },
  { type: "four_point_star", color: "#0f4c81", width: 90, height: 90 },
  { type: "five_point_star", color: "#be123c", width: 92, height: 92 },
  { type: "ring", color: "#f59e0b", width: 92, height: 92 },
  { type: "textbox", color: "#ffffff", width: 180, height: 40 }
];

type ExportFormat = {
  endpoint: string;
  ext: string;
  label?: string;
  labelKey?: string;
  descKey: string;
  suffix?: string;
};

const EXPORT_FORMATS: ExportFormat[] = [
  { endpoint: "/api/export/gia", ext: "gia", label: "GIA", descKey: "export.gia.desc" },
  {
    endpoint: "/api/export/container-node", ext: "gia", labelKey: "export.containerNode.label",
    descKey: "export.containerNode.desc", suffix: "_container_node"
  },
  { endpoint: "/api/export/lua", ext: "lua", label: "Lua", descKey: "export.lua.desc" },
  { endpoint: "/api/export/css", ext: "css", label: "CSS", descKey: "export.css.desc" },
  { endpoint: "/api/export/svg", ext: "svg", label: "SVG", descKey: "export.svg.desc" },
  { endpoint: "/api/export/json", ext: "json", label: "JSON", descKey: "export.json.desc" }
];

/** 含元件或 Lua 蒙版的场景只能导出这些格式。 */
const LUA_SAFE_ENDPOINTS = new Set(["/api/export/lua", "/api/export/json"]);

const animationDemos = {
  'moon-crane': {zh:'渡月', en:'Moon Crossing', load:() => import('../../demo/moon-crane.json?raw')},
  'solar-skiff': {zh:'逐日', en:'Sunward', load:() => import('../../demo/solar-skiff.json?raw')},
  'shuttle-hatch': {zh:'月港', en:'Hatch check', load:() => import('../../demo/shuttle-hatch.json?raw')},
  'sky-lens': {zh:'云海巡光', en:'Sky Lens', load:() => import('../../demo/sky-lens.json?raw')}
};

function App() {
  const { t, lang, toggleLang } = useI18n();
  const shapeLabels = useMemo<Record<ShapeType, string>>(
    () => ({
      ellipse: t("shape.ellipse"),
      rectangle: t("shape.rectangle"),
      triangle: t("shape.triangle"),
      four_point_star: t("shape.four_point_star"),
      five_point_star: t("shape.five_point_star"),
      ring: t("shape.ring"),
      textbox: t("shape.textbox"),
      image: t("shape.image"),
      prefab: t("shape.prefab"),
      other: t("shape.other")
    }),
    [t]
  );
  const [demo] = useState<keyof typeof animationDemos | null>(() => {
    const id = new URLSearchParams(location.search).get('demo');
    return id && Object.prototype.hasOwnProperty.call(animationDemos,id) ? id as keyof typeof animationDemos : null;
  });
  const [demoLoading, setDemoLoading] = useState(!!demo);
  const [scene, setScene] = useState<SceneDocument>(EMPTY_SCENE);
  const [selectionIds, setSelectionIds] = useState<string[]>([]);
  const [editingGroup, setEditingGroup] = useState<string | null>(null);
  const editingGroupRef = useRef<string | null>(null);
  function enterGroup(id: string | null) {
    setSolo(false);
    editingGroupRef.current = id; setEditingGroup(id); selectIds([]); setQuickEdit(null);
  }
  const selectionRef = useRef<string[]>([]);
  const selectionAnchorRef = useRef<string | null>(null);
  const selectedId = selectionIds[selectionIds.length - 1] ?? null;
  function selectIds(ids: string[], anchor?: string | null) {
    const next = [...new Set(ids)];
    selectionRef.current = next;
    selectedIdRef.current = next[next.length - 1] ?? null;
    setSelectionIds(next);
    if (anchor !== undefined) selectionAnchorRef.current = anchor;
  }
  // Existing single-item creation/import/AI entry points remain single selection.
  function setSelectedId(id: string | null) { selectIds(id ? [id] : [], id); }
  const [marquee, setMarquee] = useState<SelectionRect | null>(null);
  const [spacePanning, setSpacePanning] = useState(false);
  const spaceRef = useRef(false);
  const clipboardRef = useRef<SceneFragment>({ elements: [], layers: [] });
  const pasteOffsetRef = useRef(0);
  const gestureStartRef = useRef<{ scene: SceneDocument; selection: string[] } | null>(null);
  const nudgeRef = useRef<SceneDocument | null>(null);
  const [leftTab, setLeftTab] = useState<LeftTab>("library");
  const [assetCatalog, setAssetCatalog] = useState<LibraryCatalogState | null>(() => getCachedLibraryCatalog());
  // 图形分类与单色/彩色筛选属于「浏览位置」，不做持久化：每次打开都从基础形状开始
  const [assetGroupKey, setAssetGroupKey] = useState<string>("basic-shape");
  const [assetTone, setAssetTone] = useState<string>("all");
  const [assetQuery, setAssetQuery] = useState("");
  const [assetUse, setAssetUse] = useState("all");
  const [assetLimit, setAssetLimit] = useState(ASSET_PAGE_SIZE);
  const [assetLoading, setAssetLoading] = useState(false);
  const [assetError, setAssetError] = useState("");
  const [viewBackground, setViewBackground] = useState<CanvasViewBackground>(loadCanvasViewBackground);
  const [selectedAssetId, setSelectedAssetId] = useState<number | null>(null);
  const [assetMeta, setAssetMeta] = useState<{
    id: number;
    status: "loading" | "ready" | "missing" | "error";
    meta?: SpriteMeta | null;
  } | null>(null);
  const [, refreshImageMeta] = useState(0);
  const [rightTab, setRightTab] = useState<RightTab>("props");
  const [sourceType, setSourceType] = useState<SourceType>("css");
  const [sourceContent, setSourceContent] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [previewTab, setPreviewTab] = useState<PreviewTab>("json");
  const [generatedJson, setGeneratedJson] = useState(JSON.stringify(EMPTY_SCENE(), null, 2));
  const [generatedCss, setGeneratedCss] = useState("");
  const [generatedSvg, setGeneratedSvg] = useState("");
  const [generatedLua, setGeneratedLua] = useState("");
  const [svgExportWarning, setSvgExportWarning] = useState<string | null>(null);
  const [giaGroupName, setGiaGroupName] = useState(() => formatGiaGroupName(new Date()));
  const [warnings, setWarnings] = useState<string[]>([]);
  const [status, setStatus] = useState(() => t("statusbar.welcome"));
  const [zoom, setZoom] = useState(1);
  const autoFit = useRef(true);
  const [lockAspectRatio, setLockAspectRatio] = useState(true);
  const [sceneScaleInput, setSceneScaleInput] = useState("0.5");
  const [quickEdit, setQuickEdit] = useState<LayerMenuAt|null>(null);
  const [hoveredRow, setHoveredRow] = useState<string|null>(null);
  const [hoveredShape, setHoveredShape] = useState<string|null>(null);
  const [renameRequest,setRenameRequest] = useState<{id:string}|null>(null);
  const [layerReset,setLayerReset] = useState(0);
  const [pendingUngroup,setPendingUngroup] = useState<{scene:SceneDocument;ids:string[];names:string[]}|null>(null);
  const [solo,setSolo] = useState(false);
  const [aiScope,setAiScopeState] = useState<string|null>(null);
  const aiScopeRef = useRef<string|null>(null);
  const [aiEdit,setAiEdit] = useState<AiEditChange|null>(null);
  const [review]=useState(createReviewStore);
  const reviewPosition=useRef<ReviewPosition>();
  const [reviewOpen,setReviewOpen]=useState(false);
  function allowReplacement() {
    return !review.get().notes.length || window.confirm(lang==='zh'?'替换作品将清空批注。请先保存批注 JSON。继续替换？':'Replacing artwork clears notes. Save your review JSON first. Continue?');
  }
  const [showChangesRequest,setShowChangesRequest] = useState(0);
  const revertAi = useRef<RevertLayerEdit|null>(null);
  const changedLayers = useMemo(()=>{
    if(!aiEdit)return NO_CHANGED_LAYERS;
    if(!aiEdit.removed)return aiEdit.changedIds;
    const index=layerIndex(layersOf(aiEdit.after));
    return new Set([...aiEdit.changedIds].filter(id=>index.has(id)));
  },[aiEdit]);
  function setAiScope(id:string|null) {
    aiScopeRef.current=id;
    setAiScopeState(id);
    setLeftTab('layers');
  }
  function resetLayerView() {
    reviewPosition.current=undefined;
    review.save([]);setReviewOpen(false);
    setLayerReset(value=>value+1);
    setRenameRequest(null); setHoveredRow(null); setHoveredShape(null); setSolo(false);
    setAiEdit(null); setShowChangesRequest(0);
    aiScopeRef.current=null; setAiScopeState(null);
  }
  const [snapConfig, setSnapConfig] = useState<SnapConfig>(DEFAULT_SNAP_CONFIG);
  const [guideLines, setGuideLines] = useState<GuideLine[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [luaDialogOpen, setLuaDialogOpen] = useState(false);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  const [propsView, setPropsView] = useState<"element" | "canvas">("canvas");
  const [elementTab, setElementTab] = useState<"basic" | "advanced">("basic");
  const [showMaskGuides, setShowMaskGuides] = useState(true);
  const [maskDraft, setMaskDraft] = useState<{ id: string; source: SceneElement; mask: LuaMask } | null>(null);
  const previewMask = useCallback((mask: LuaMask | null) => {
    const source = sceneRef.current.elements.find(element => element.id === selectedIdRef.current);
    setMaskDraft(mask && source ? { id: source.id, source, mask } : null);
  }, []);
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const [helpPage, setHelpPage] = useState<HelpPage | null>(() => {
    if (demo) return null;
    try {
      return localStorage.getItem(TOUR_SEEN_KEY) ? null : "welcome";
    } catch {
      return "welcome";
    }
  });

  const leftPanelRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const viewBgFileRef = useRef<HTMLInputElement | null>(null);
  const interactionRef = useRef<InteractionState>(null);
  const zoomRef = useRef(zoom);
  const sceneRef = useRef(scene);
  const revision = useRef(Date.now());
  function publishScene(next: SceneDocument) {
    revision.current++;
    sceneRef.current = next;
    setScene(next);
  }
  const selectedIdRef = useRef(selectedId);
  const snapConfigRef = useRef(snapConfig);
  // 场景不可变更新，历史共享未改动的图元，避免每一步深拷贝整个场景。
  const historyRef = useRef<SceneDocument[]>([scene]);
  const historyIndexRef = useRef(0);
  const [previewRevision, setPreviewRevision] = useState(0);
  const previewCacheRef = useRef<Partial<Record<PreviewTab, { scene: SceneDocument; text: string }>>>({});
  const saveAndApplyRef = useRef<() => Promise<void>>(async () => {});
  const keyboardRef = useRef<(event: KeyboardEvent) => void>(() => {});
  const clipboardEventRef = useRef<(event: ClipboardEvent) => void>(() => {});

  const orderedElements = useMemo(
    () => [...scene.elements].sort((a, b) => a.zIndex - b.zIndex),
    [scene.elements]
  );
  const sceneLayers = useMemo(() => layersOf(scene), [scene]);
  const layersIndex = useMemo(() => layerIndex(sceneLayers), [sceneLayers]);
  const canvasTargets = useMemo(() => new Map(scene.elements.map(e => [e.id,
    canvasSelectionTarget(scene,e.id,editingGroup,{layers:sceneLayers,index:layersIndex})])), [scene,editingGroup,sceneLayers,layersIndex]);
  const drawnElements = useMemo(() => visibleElements(scene), [scene]);
  const [spineDialog, setSpineDialog] = useState(false);
  const [spinePreview, setSpinePreview] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const playhead = useRef(0);
  const [cachedClip, setCachedClip] = useState<{ scene: SceneDocument; clip: Clip } | null>(null);
  const clip = cachedClip?.scene === scene ? cachedClip.clip : null;
  const [spineError, setSpineError] = useState('');
  const demoToPlay = useRef<SceneDocument | null>(null);
  function seek(t: number) { playhead.current=t; setTime(t); }
  useEffect(() => {
    setPlaying(false); seek(0); setSpineError('');
    if (!scene.spine || clip) return;
    const abort = new AbortController();
    compileSpine(scene,scene.spine,abort.signal).then(compiled=>{
      if (abort.signal.aborted) return;
      setCachedClip({scene,clip:compiled});
      if (demoToPlay.current === scene) {
        demoToPlay.current = null;
        setSpinePreview(true);
        setPlaying(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      }
    }).catch(e=>{ if (!abort.signal.aborted) setSpineError(String(e)); });
    return ()=>abort.abort();
  }, [scene]);
  useEffect(() => {
    if (reviewOpen || !playing || !clip || !clip.duration) return;
    const start = performance.now(), offset=playhead.current;
    let handle=0;
    function tick(now: number) {
      const elapsed=offset+(now-start)/1000;
      if (!clip!.loop && elapsed>=clip!.duration) { seek(clip!.duration); setPlaying(false); return; }
      seek(elapsed%clip!.duration); handle=requestAnimationFrame(tick);
    }
    handle=requestAnimationFrame(tick);
    return ()=>cancelAnimationFrame(handle);
  }, [playing,clip,reviewOpen]);
  async function applySpine(motion: SpineMotion | null) {
    const current=sceneRef.current;
    const compiled=motion ? await compileSpine(current,motion) : null;
    if (sceneRef.current!==current) throw new Error(lang==='zh'?'场景已更改，请重新应用。':'Scene changed. Apply again.');
    commitScene({...current,spine:motion});
    setCachedClip(compiled ? {scene:sceneRef.current,clip:compiled} : null);
    seek(0); setPlaying(false); setSpinePreview(!!compiled);
  }
  const poses = useMemo(()=>spinePreview && clip ? sampleSpine(clip,time) : [],[clip,time,spinePreview]);
  const posedLeaves = useMemo(()=>poses.length && clip ? poseLayers(sceneLayers,clip.ids,poses) : undefined,[sceneLayers,clip,poses]);
  const fillLeaves = useMemo(()=>new Set(Object.values(clip?.fills??{}).flat()),[clip]);
  const selectedGroup = selectedId && layersIndex.get(selectedId)?.node.kind === "group" ? layersIndex.get(selectedId)!.node : null;
  const selectedLeafSet = useMemo(() => new Set(selectedLeafIds(scene, selectionIds.filter(id => layersIndex.has(id)))), [scene, selectionIds, layersIndex]);
  const hasPrefabs = drawnElements.some((element) => element.type === "prefab");
  const hasLuaMasks = drawnElements.some(element => luaMaskActive(element.luaMask));
  const luaOnly = hasPrefabs || hasLuaMasks;
  // Masks, feathering and fill all export to container-node GIA; prefabs stay Lua-only.
  const containerExportAllowed = !scene.elements.some(e => e.type === "prefab" || e.type === "textbox" || e.type === "other") && !(scene.canvas.mask?.enabled && scene.canvas.mask?.shapeType === 2);
  const luaOnlyHint = hasLuaMasks ? t("luaMask.exportHint") : t("prefab.luaOnly");

  const selectedElement = useMemo(
    () => orderedElements.find((element) => element.id === selectedId) ?? null,
    [orderedElements, selectedId]
  );
  const selectedIds = useMemo(() => new Set(selectionIds), [selectionIds]);
  const layerState = useMemo(()=>layerSelection(scene,selectionIds),[scene,selectionIds]);
  const focusGroup = layerState.roots.length===1 && layerState.canUngroup ? layerState.roots[0] : null;
  const hoveredBounds = useMemo(()=>{
    if(!hoveredRow || !layersIndex.get(hoveredRow)?.visible)return null;
    const ids = new Set(selectedLeafIds(scene,[hoveredRow]));
    return selectionBounds(drawnElements.filter(e=>ids.has(e.id)));
  },[scene,drawnElements,layersIndex,hoveredRow]);
  const scopedLayer = aiScope ? layersIndex.get(aiScope)?.node : null;
  const aiScopeLabel = aiScope && aiScope===focusGroup ? (lang==='zh'?'解除 AI 范围':'Clear AI scope') : (lang==='zh'?'仅允许 AI 编辑此组':'Limit AI to this group');
  const revealLabel = lang==='zh' ? '在图层中定位' : 'Reveal in Layers';
  const selectedElements = useMemo(() => orderedElements.filter(element => selectedLeafSet.has(element.id)), [orderedElements, selectedLeafSet]);
  const selectedBounds = useMemo(() => selectionBounds(selectedElements), [selectedElements]);
  const multiSelected = selectionIds.length > 1 || !!selectedGroup;
  const groupPath: LayerNode[] = [];
  for (let id = editingGroup; id && layersIndex.has(id); id = layersIndex.get(id)!.parentId) groupPath.unshift(layersIndex.get(id)!.node);
  useEffect(() => {
    const scope=editingGroupRef.current;
    if (scope && (!layersIndex.has(scope) || selectionRef.current.some(id=>layersIndex.has(id) && !layerInScope(layersIndex,id,scope)))) {
      editingGroupRef.current=null; setEditingGroup(null); setSolo(false);
    }
    const remaining = selectionRef.current.filter(id => layersIndex.has(id));
    if (remaining.length !== selectionRef.current.length) selectIds(remaining);
  }, [layersIndex,selectionIds]);

  const canvasMask = useMemo(() => canvasMaskOf(scene.canvas), [scene.canvas]);
  const canvasMaskWidth = canvasMask.width ?? scene.canvas.width;
  const canvasMaskHeight = canvasMask.height ?? scene.canvas.height;

  const quickEditElement = useMemo(
    () => (quickEdit ? orderedElements.find((element) => element.id === quickEdit.targetId) ?? null : null),
    [orderedElements, quickEdit]
  );

  const baseShapePresets = scene.library.baseShapePresets ?? defaultBaseShapePresets;

  const assetGroups = useMemo<LibraryGroup[]>(() => {
    const prefabGroup = { key: "prefab", label: t("shape.prefab"), ids: [], tones: [] };
    if (!assetCatalog) return [{ key: "basic-shape", label: t("library.basicShape"), ids: [], tones: [] }, prefabGroup];
    const assets = Object.values(assetCatalog.assets);
    const tones: LibraryToneBucket[] = (["mono", "color", null] as const).map((tone) => ({
      tone, label: toneLabel(tone), ids: assets.filter((asset) => asset.tone === tone).map((asset) => asset.id)
    })).filter((bucket) => bucket.ids.length > 0);
    return [{ key: "all", label: t("library.allAssets"), ids: assets.map((asset) => asset.id).sort((a, b) => a - b), tones },
      ...assetCatalog.groups, prefabGroup];
  }, [assetCatalog, t]);
  const activeAssetGroup = useMemo<LibraryGroup | null>(
    () => assetGroups.find((group) => group.key === assetGroupKey) ?? assetGroups[0] ?? null,
    [assetGroups, assetGroupKey]
  );
  // 基础形状沿用原有的预设卡片链路，只有素材分组才渲染素材网格
  const isPrefabGroup = activeAssetGroup?.key === "prefab";
  const isSpriteGroup = Boolean(activeAssetGroup && activeAssetGroup.key !== "basic-shape" && !isPrefabGroup);
  const toneBuckets = activeAssetGroup?.tones ?? [];
  const hasToneSplit = toneBuckets.length > 1;

  const scopedAssetIds = useMemo(() => {
    if (!activeAssetGroup) {
      return [];
    }
    if (!hasToneSplit || assetTone === "all") {
      return activeAssetGroup.ids;
    }
    const bucket = toneBuckets.find((item) => (item.tone ?? "flat") === assetTone);
    return bucket ? bucket.ids : activeAssetGroup.ids;
  }, [activeAssetGroup, assetTone, hasToneSplit, toneBuckets]);

  const hasAssetUses = useMemo(
    () => Object.values(assetCatalog?.assets ?? {}).some((asset) => asset.uses.length > 0),
    [assetCatalog]
  );
  const filteredAssetIds = useMemo(() => {
    return assetCatalog ? filterLibraryAssetIds(assetCatalog, scopedAssetIds, { query: assetQuery, use: hasAssetUses ? assetUse : "all" }) : [];
  }, [assetCatalog, scopedAssetIds, assetQuery, assetUse, hasAssetUses]);
  const assetUseCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const id of scopedAssetIds) {
      const uses = assetCatalog?.assets[id]?.uses ?? [];
      for (const [code, filter] of Object.entries(assetCatalog?.useTaxonomy.filters ?? {})) {
        if (filter.uses.some((use) => uses.includes(use))) counts.set(code, (counts.get(code) ?? 0) + 1);
      }
    }
    return counts;
  }, [assetCatalog, scopedAssetIds]);

  const visibleAssetIds = useMemo(
    () => filteredAssetIds.slice(0, assetLimit),
    [filteredAssetIds, assetLimit]
  );

  function toneLabel(tone: LibraryTone | null): string {
    if (tone === "mono") {
      return t("library.toneMono");
    }
    if (tone === "color") {
      return t("library.toneColor");
    }
    return t("library.toneOther");
  }

  function toneBucketCount(bucket: LibraryToneBucket): number {
    return bucket.ids.length;
  }

  const assetToneById = useMemo(() => {
    const map = new Map<number, LibraryTone | null>();
    activeAssetGroup?.tones.forEach((bucket) => bucket.ids.forEach((id) => map.set(id, bucket.tone)));
    return map;
  }, [activeAssetGroup]);

  /** 新增素材的可拉伸方向采用预览尺寸，未切片方向保留原始厚度。 */
  function defaultAssetSize(assetId: number, meta?: SpriteMeta | null): { width: number; height: number } {
    return defaultLibraryImageSize(meta !== undefined ? meta : readMetaCache(assetId), DEFAULT_ASSET_SIZE);
  }

  function assetOverrides(assetId: number, label?: string, meta?: SpriteMeta | null): Partial<SceneElement> {
    const size = defaultAssetSize(assetId, meta);
    return {
      name: `${label ? `${label} ` : ""}${assetId}`,
      width: size.width,
      height: size.height,
      imageAssetId: assetId,
      imageTint: true,
      imageType: resolveImageType(meta !== undefined ? meta : readMetaCache(assetId)),
      // 单色/彩色素材统一默认染白（导出中性色）；查看背景偏浅时白蒙版对比会变弱，需要时自行改色或换深色查看背景
      color: "#ffffff",
      opacity: 1
    };
  }

  async function addAssetToCanvas(assetId: number, label?: string, x?: number, y?: number) {
    let meta: SpriteMeta | null | undefined;
    try {
      meta = await loadSpriteMeta(assetId);
    } catch {
      meta = readMetaCache(assetId);
    }
    const element = addShapeToCanvas("image", x, y, assetOverrides(assetId, label, meta));
    if (element) {
      setStatus(t("statusbar.assetAdded", { name: element.name }));
    }
    return element;
  }

  function prefabOverrides(info: PrefabInfo): Partial<SceneElement> {
    const name = info.names[lang === "zh" ? "zh-CN" : "en-US"] || info.names["zh-CN"] || info.names["en-US"] || t("shape.prefab");
    return { name: `${name} ${info.id}`, prefabId: info.id, prefabVariable: defaultPrefabVariable(info.id),
      width: info.width ?? DEFAULT_ASSET_SIZE, height: info.height ?? DEFAULT_ASSET_SIZE, color: "#ffffff", opacity: 1 };
  }

  async function addPrefabToCanvas(info: PrefabInfo) {
    try {
      const checked = await getPrefabInfo(info.id);
      if (!checked.imageUrl) return;
      addShapeToCanvas("prefab", undefined, undefined, prefabOverrides(checked));
    } catch {
      setStatus(t("prefab.error.unavailable"));
    }
  }

  function selectAssetGroup(key: string) {
    setAssetGroupKey(key);
    setAssetTone("all");
    setAssetLimit(ASSET_PAGE_SIZE);
  }

  function selectAssetTone(tone: string) {
    setAssetTone(tone);
    setAssetLimit(ASSET_PAGE_SIZE);
  }

  async function reloadAssetCatalog(refresh: boolean) {
    setAssetLoading(true);
    try {
      const next = await loadLibraryCatalog({ refresh });
      setAssetCatalog(next);
      setAssetError("");
    } catch (error) {
      setAssetError(error instanceof Error ? error.message : t("library.loadFailed"));
    } finally {
      setAssetLoading(false);
    }
  }

  function selectAsset(id: number) {
    setSelectedAssetId(id);
    setAssetMeta({ id, status: "loading" });
    loadSpriteMeta(id)
      .then((meta) => {
        setAssetMeta((current) =>
          current && current.id === id ? { id, status: meta ? "ready" : "missing", meta } : current
        );
      })
      .catch(() => {
        setAssetMeta((current) => (current && current.id === id ? { id, status: "error" } : current));
      });
  }

  function handleAssetGridScroll(event: React.UIEvent<HTMLDivElement>) {
    const grid = event.currentTarget;
    if (grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 48) {
      setAssetLimit((current) => (current >= filteredAssetIds.length ? current : current + ASSET_PAGE_SIZE));
    }
  }

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = subscribeLibraryCatalog((state) => {
      if (!cancelled) {
        setAssetCatalog(state);
      }
    });
    setAssetLoading(true);
    loadLibraryCatalog()
      .then((state) => {
        if (!cancelled) {
          setAssetCatalog(state);
          setAssetError("");
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setAssetError(error instanceof Error ? error.message : t("library.loadFailed"));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAssetLoading(false);
        }
      });
    return () => {
      cancelled = true;
      unsubscribe();
    };
    // 素材索引只加载一次，后续更新由订阅推送
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setAssetLimit(ASSET_PAGE_SIZE);
  }, [assetGroupKey, assetTone, assetQuery, assetUse]);

  useEffect(() => {
    if (assetCatalog && assetUse !== "all" && (!hasAssetUses || !assetCatalog.useTaxonomy.filters?.[assetUse])) {
      setAssetUse("all");
    }
  }, [assetCatalog, assetUse, hasAssetUses]);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    snapConfigRef.current = snapConfig;
  }, [snapConfig]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    if (selectedId) {
      setRightTab("props");
      setPropsView("element");
    } else {
      setPropsView("canvas");
    }
  }, [selectedId]);

  useEffect(() => {
    if (!exportOpen) {
      return;
    }
    const close = () => setExportOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [exportOpen]);

  useEffect(() => {
    if (!stageRef.current) return;
    const observer = new ResizeObserver(() => {
      if (autoFit.current) fitCanvasToStage();
    });
    observer.observe(stageRef.current);
    return () => observer.disconnect();
  }, []);

  function replaceScene(nextSceneOrUpdater: SceneDocument | ((current: SceneDocument) => SceneDocument)) {
    const current = sceneRef.current;
    const next = normalizeSceneLayers(normalizeCachedImageTypes(typeof nextSceneOrUpdater === "function" ? nextSceneOrUpdater(current) : nextSceneOrUpdater));
    if (sameValue(current, next)) return;
    publishScene(next);
  }

  function syncHistoryState() {
    setHistoryState({
      canUndo: historyIndexRef.current > 0,
      canRedo: historyIndexRef.current < historyRef.current.length - 1
    });
  }

  function commitHistory(nextScene: SceneDocument) {
    if (sameValue(historyRef.current[historyIndexRef.current], nextScene)) return;
    const trimmed = historyRef.current.slice(0, historyIndexRef.current + 1);
    trimmed.push(nextScene);
    // 当前状态 + 最近 100 次编辑，限制长会话内存；批量操作只占一步。
    if (trimmed.length > 101) trimmed.shift();
    historyRef.current = trimmed;
    historyIndexRef.current = trimmed.length - 1;
    syncHistoryState();
  }

  useEffect(() => {
    if (!demo) return;
    const initial = sceneRef.current;
    let cancelled = false;
    let frame = 0;
    animationDemos[demo].load().then(({default:source}) => {
      if (cancelled || sceneRef.current !== initial) return;
      replaceScene(ensureSceneLibrary({...EMPTY_SCENE(), ...JSON.parse(source)}));
      demoToPlay.current = sceneRef.current;
      historyRef.current = [sceneRef.current];
      historyIndexRef.current = 0;
      syncHistoryState();
      frame = requestAnimationFrame(() => fitCanvasToStage());
    }).catch(error => {
      if (!cancelled) setStatus(`${lang === 'zh' ? '示例加载失败' : 'Demo load failed'}: ${error}`);
    }).finally(() => {
      if (!cancelled) setDemoLoading(false);
    });
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [demo]);

  function commitScene(nextSceneOrUpdater: SceneDocument | ((current: SceneDocument) => SceneDocument)) {
    const current = sceneRef.current;
    const rawNext = typeof nextSceneOrUpdater === "function" ? nextSceneOrUpdater(current) : nextSceneOrUpdater;
    const next = normalizeSceneLayers(normalizeCachedImageTypes(rawNext.library === current.library ? rawNext : ensureSceneLibrary(rawNext)));
    if (sameValue(current, next)) return;
    const previous = new Map(current.elements.map((element) => [element.id, element]));
    const addedPrefabs = next.elements.filter((element) => element.type === "prefab" && element.prefabId &&
      (previous.get(element.id)?.type !== "prefab" || previous.get(element.id)?.prefabId !== element.prefabId));
    // 同步 ref 后再交给 React 渲染，连续工具调用无需等待下一次 render。
    publishScene(next);
    commitHistory(next);
    void recordAddedPrefabs(addedPrefabs.map((element) => element.prefabId!));
  }

  const sceneImageAssetKey = [...new Set([...scene.elements, ...scene.library.savedItems.flatMap(savedItemElements)]
    .filter((element) => element.type === "image" && element.imageAssetId)
    .map((element) => element.imageAssetId!))].sort((a, b) => a - b).join(",");
  useEffect(() => {
    if (!sceneImageAssetKey) return;
    let active = true;
    const ids = sceneImageAssetKey.split(",").map(Number);
    let index = 0;
    const load = async () => {
      while (active && index < ids.length) {
        const id = ids[index++];
        try { await loadSpriteMeta(id); } catch { /* Leave unresolved metadata retryable. */ }
      }
    };
    void Promise.all(Array.from({ length: Math.min(4, ids.length) }, load)).then(() => {
      if (!active) return;
      // Metadata resolution belongs to the original edit, so undo/redo never adds a separate type change.
      historyRef.current = historyRef.current.map(normalizeCachedImageTypes);
      replaceScene(normalizeCachedImageTypes);
      refreshImageMeta((revision) => revision + 1);
    });
    return () => { active = false; };
  }, [sceneImageAssetKey]);

  function undoScene() {
    finishNudge();
    if (historyIndexRef.current <= 0) {
      return;
    }
    historyIndexRef.current -= 1;
    const snapshot = historyRef.current[historyIndexRef.current];
    if (aiEdit && (snapshot===aiEdit.before || sameValue(snapshot,aiEdit.before))) setAiEdit(null);
    publishScene(snapshot);
    setSelectedId(null);
    setQuickEdit(null);
    setStatus(t("statusbar.undone"));
    syncHistoryState();
  }

  function redoScene() {
    finishNudge();
    if (historyIndexRef.current >= historyRef.current.length - 1) {
      return;
    }
    historyIndexRef.current += 1;
    const snapshot = historyRef.current[historyIndexRef.current];
    publishScene(snapshot);
    setSelectedId(null);
    setQuickEdit(null);
    setStatus(t("statusbar.redone"));
    syncHistoryState();
  }

  function canCaptureShortcut(target: EventTarget | null) {
    const element = target as HTMLElement | null;
    if (!element) {
      return true;
    }
    return !editableTarget(element);
  }

  function getScenePointer(clientX: number, clientY: number) {
    if (!canvasRef.current) {
      return null;
    }
    const rect = canvasRef.current.getBoundingClientRect();
    const currentScene = sceneRef.current;
    const scaleX = currentScene.canvas.width / rect.width;
    const scaleY = currentScene.canvas.height / rect.height;
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY
    };
  }

  function finishNudge() {
    if (!nudgeRef.current) return;
    nudgeRef.current = null;
    commitHistory(sceneRef.current);
  }

  function cancelGesture() {
    const start = gestureStartRef.current;
    if (start) { replaceScene(start.scene); selectIds(start.selection); }
    interactionRef.current = null; gestureStartRef.current = null;
    setMarquee(null); setGuideLines([]);
  }

  function copySelected(cut = false) {
    const fragment=copyLayers(sceneRef.current,selectionRef.current);
    if (!fragment.layers.length) return "";
    clipboardRef.current=fragment;
    pasteOffsetRef.current=0;
    const text=JSON.stringify({format:"miliastra-editor-selection",...fragment});
    if(cut) removeSelected();
    setStatus(t(cut?"selection.cutStatus":"selection.copyStatus",{n:fragment.elements.length}));
    return text;
  }

  function copySelectionToClipboard() {
    const text=copySelected();
    if(text) void navigator.clipboard?.writeText(text).catch(()=>{ /* The in-page Paste button remains available. */ });
  }

  function pasteSelected(inPlace = false) {
    finishNudge();
    if(!clipboardRef.current.layers.length)return;
    const current=sceneRef.current;
    const offset=inPlace?0:++pasteOffsetRef.current*10;
    const clones=cloneLayers(clipboardRef.current,()=>crypto.randomUUID(),offset);
    const target=insertionTarget(current,selectionRef.current,editingGroupRef.current);
    layerAction(()=>insertLayers(current,clones,target.parentId,target.beforeId),clones.layers.map(e=>e.id));
  }

  function duplicateSelected() {
    finishNudge();
    const current=sceneRef.current;
    if(!selectionRef.current.length)return;
    const clones=cloneLayers(copyLayers(current,selectionRef.current),()=>crypto.randomUUID(),10);
    const target=insertionTarget(current,selectionRef.current,editingGroupRef.current);
    layerAction(()=>insertLayers(current,clones,target.parentId,target.beforeId),clones.layers.map(e=>e.id));
  }

  function selectClicked(id: string, event: {shiftKey:boolean;ctrlKey:boolean;metaKey:boolean}, range = false, visibleOrder?: string[]) {
    finishNudge();
    const toggle=event.ctrlKey||event.metaKey||(!range&&event.shiftKey);
    const order=visibleOrder ?? [...layerIndex(layersOf(sceneRef.current)).keys()].reverse();
    const ids=clickSelection(selectionRef.current,id,toggle,range&&event.shiftKey,order,selectionAnchorRef.current);
    selectIds(ids,range&&event.shiftKey?undefined:id);setQuickEdit(null);
  }

  function layerAction(action: () => SceneDocument, selection?: string[]) {
    finishNudge();
    try { commitScene(action()); if(selection)selectIds(selection); setQuickEdit(null); }
    catch(error) { setStatus(error instanceof Error ? error.message : String(error)); }
  }

  function setLayerFlag(flag:LayerFlag) {
    layerAction(()=>toggleLayerFlag(sceneRef.current,selectionRef.current,flag));
  }

  function closeLayerMenu() {
    setQuickEdit(null);
    setHoveredRow(null);
  }

  function revealLayers(ids=selectionRef.current) {
    selectIds(ids,ids[ids.length-1]??null);
    openStartPanel('layers');
  }

  function renameLayer() {
    const id=selectionRef.current[0];
    if(!id || selectionRef.current.length!==1)return;
    setLeftTab('layers');
    setRenameRequest({id});
  }

  function openLayerMenu(id:string,x:number,y:number,canvas=false) {
    if(interactionRef.current || !layersIndex.has(id))return;
    finishNudge();
    if(!selectionRef.current.includes(id))setSelectedId(id);
    const point=canvas && getScenePointer(x,y);
    setHoveredRow(null); setHoveredShape(null);
    setQuickEdit({x,y,targetId:id,hits:point?layersAtPoint(orderedElements,layersIndex,editingGroup,point):undefined});
  }

  function groupSelected() {
    const id=crypto.randomUUID();
    layerAction(()=>groupLayers(sceneRef.current,selectionRef.current,id,t("groups.defaultName")),[id]);
  }

  function ungroupSelected() {
    const current=sceneRef.current;
    const {roots,canUngroup,animated}=layerSelection(current,selectionRef.current);
    if(!canUngroup)return;
    if(animated.length){setPendingUngroup({scene:current,ids:roots,names:animated});return;}
    applyUngroup(current,roots);
  }

  function applyUngroup(current:SceneDocument,ids:string[]) {
    setPendingUngroup(null);
    if(current!==sceneRef.current){setStatus(lang==='zh'?'图层已更改，请重新选择。':'Layers changed. Select again.');return;}
    const index=layerIndex(layersOf(current));
    const children=ids.flatMap(id=>{const node=index.get(id)!.node;return node.kind==="group"?node.children.map(n=>n.id):[];});
    layerAction(()=>ungroupLayers(current,ids),children);
  }

  clipboardEventRef.current = event => {
    if(document.querySelector("dialog[open]")||!canCaptureShortcut(event.target)||interactionRef.current||event.defaultPrevented)return;
    finishNudge();
    if(event.type==="copy"||event.type==="cut") {
      if(!selectionRef.current.length)return;
      // Clipboard events provide synchronous write access without permission prompts.
      const text=copySelected(event.type==="cut");
      event.clipboardData?.setData("text/plain",text);
      event.preventDefault();
    } else if(event.type==="paste") {
      const text=event.clipboardData?.getData("text/plain");
      if(!clipboardRef.current.layers.length)return;
      // Only reuse the in-page clipboard when the system still contains this selection.
      if(text) {
        try { const data=JSON.parse(text);if(data.format!=="miliastra-editor-selection"||JSON.stringify(data.elements)!==JSON.stringify(clipboardRef.current.elements)||JSON.stringify(data.layers)!==JSON.stringify(clipboardRef.current.layers))return; }
        catch {return;}
      }
      event.preventDefault();pasteSelected();
    }
  };

  keyboardRef.current = event => {
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||document.querySelector("dialog[open]"))return;
    const key=event.key.toLowerCase(),mod=event.ctrlKey||event.metaKey;
    if(!canCaptureShortcut(event.target))return;
    if(key==="escape") {
      event.preventDefault();
      if(interactionRef.current)cancelGesture();
      else if(nudgeRef.current) {const start=nudgeRef.current;nudgeRef.current=null;replaceScene(start);}
      else if(editingGroupRef.current) {const parent=layerIndex(layersOf(sceneRef.current)).get(editingGroupRef.current)?.parentId??null;enterGroup(parent);}
      else {selectIds([]);setQuickEdit(null);}
      return;
    }
    if(event.code==="Space"&&!mod&&!event.altKey) {event.preventDefault();spaceRef.current=true;setSpacePanning(true);return;}
    if(interactionRef.current)return;
    if(key.startsWith("arrow")&&!mod&&!event.altKey) {
      if(!selectionRef.current.length)return;
      event.preventDefault();
      if(!nudgeRef.current)nudgeRef.current=sceneRef.current;
      const step=event.shiftKey?10:1;
      const dx=key==="arrowleft"?-step:key==="arrowright"?step:0;
      const dy=key==="arrowup"?-step:key==="arrowdown"?step:0;
      replaceScene(current=>({...current,elements:translateSelection(current.elements,selectedLeafIds(current,selectionRef.current),dx,dy,current.canvas)}));
      return;
    }
    finishNudge();
    if(key==='f2' && !mod && !event.altKey && selectionRef.current.length===1){event.preventDefault();renameLayer();return;}
    if(key==="delete"||key==="backspace") {if(selectionRef.current.length){event.preventDefault();removeSelected();}return;}
    if(key==="?"&&!mod) {event.preventDefault();setHelpPage("shortcuts");return;}
    if(!mod||event.altKey)return;
    if(key==="a") {event.preventDefault();const current=sceneRef.current;selectIds([...new Set(current.elements.map(e=>canvasSelectionTarget(current,e.id,editingGroupRef.current)).filter((id):id is string=>id!==null))]);setQuickEdit(null);}
    else if(key==="g") {event.preventDefault();event.shiftKey?ungroupSelected():groupSelected();}
    else if(key==="l"&&event.shiftKey) {event.preventDefault();setLayerFlag('locked');}
    else if(key==="d") {event.preventDefault();if(!event.repeat)duplicateSelected();}
    else if(key==="z") {event.preventDefault();event.shiftKey?redoScene():undoScene();}
    else if(key==="y") {event.preventDefault();redoScene();}
    else if(key==="s") {event.preventDefault();void saveAndApplyRef.current();}
    else if(event.code==="BracketLeft"||event.code==="BracketRight") {
      event.preventDefault();moveLayer(event.code==="BracketRight"?(event.shiftKey?"top":"up"):(event.shiftKey?"bottom":"down"));
    } else if(key==="0") {event.preventDefault();fitCanvasToStage();}
    else if(key==="1") {event.preventDefault();handleZoomChange(1);}
    else if(key==="+"||key==="=") {event.preventDefault();handleZoomChange(zoomRef.current+.1);}
    else if(key==="-") {event.preventDefault();handleZoomChange(zoomRef.current-.1);}
    else if(key==="v"&&event.shiftKey&&clipboardRef.current.layers.length) {event.preventDefault();pasteSelected(true);}
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => keyboardRef.current(event);
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") { spaceRef.current = false; setSpacePanning(false); }
      if (event.key.startsWith("Arrow")) finishNudge();
    };
    const handleClipboard = (event: ClipboardEvent) => clipboardEventRef.current(event);
    const handleBlur = () => { spaceRef.current = false; setSpacePanning(false); finishNudge(); cancelGesture(); };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    for (const name of ["copy", "cut", "paste"]) window.addEventListener(name, handleClipboard as EventListener);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
      for (const name of ["copy", "cut", "paste"]) window.removeEventListener(name, handleClipboard as EventListener);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const handleMouseMove = (event: MouseEvent) => {
      const action = interactionRef.current;
      if (!action) {
        return;
      }

      if (action.kind === "pan" && stageRef.current) {
        stageRef.current.scrollLeft = action.scrollLeft - (event.clientX - action.startX);
        stageRef.current.scrollTop = action.scrollTop - (event.clientY - action.startY);
        return;
      }

      if (action.kind === "marquee") {
        const pointer = getScenePointer(event.clientX, event.clientY);
        if (!pointer || Math.hypot(event.clientX-action.startX,event.clientY-action.startY) < 3) return;
        const rect = selectionRect(action.origin,pointer);
        setMarquee(rect);
        const current=sceneRef.current;
        const matches = [...new Set(current.elements.filter(element=>intersectsSelection(element,rect))
          .map(element=>canvasSelectionTarget(current,element.id,editingGroupRef.current)).filter((id):id is string=>id!==null))];
        selectIds(action.additive ? [...action.initial,...matches] : matches);
        return;
      }

      if (action.kind === "shape") {
        const pointer = getScenePointer(event.clientX, event.clientY);
        if (!pointer) return;
        if(action.pendingCopy) {
          const {ids,x,y}=action.pendingCopy;
          if(Math.hypot(event.clientX-x,event.clientY-y)<3)return;
          const current=sceneRef.current;
          const clones=cloneLayers(copyLayers(current,ids),()=>crypto.randomUUID(),0);
          const insertion=insertionTarget(current,ids,editingGroupRef.current);
          try { replaceScene(insertLayers(current,clones,insertion.parentId,insertion.beforeId)); }
          catch(error){cancelGesture();setStatus(error instanceof Error?error.message:String(error));return;}
          const copied=clones.layers.map(n=>n.id);
          selectIds(copied,copied[copied.length-1]);
          action.ids=clones.elements.map(e=>e.id);
          action.source=sceneRef.current.elements;
          action.pendingCopy=undefined;
        }
        const cfg = snapConfigRef.current;
        let dx = pointer.x - action.startX;
        let dy = pointer.y - action.startY;

        if (event.shiftKey) {
          if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0;
        }
        const centerX=action.bounds.x+action.bounds.width/2,centerY=action.bounds.y+action.bounds.height/2;
        let finalX=centerX+dx,finalY=centerY+dy;
        let guides: GuideLine[] = [];

        if (cfg.enabled) {
          if (cfg.gridSize > 0) {
            finalX = snapToGrid(finalX, cfg.gridSize);
            finalY = snapToGrid(finalY, cfg.gridSize);
          }

          if (cfg.snapToElements) {
              const others = visibleElements(sceneRef.current).filter((el) => !action.ids.includes(el.id));
              const threshold = 6 / zoomRef.current;
              const snap = computeSnapGuides(
                { x: finalX, y: finalY, width: action.bounds.width, height: action.bounds.height },
                others,
                threshold
              );
              finalX = snap.x;
              finalY = snap.y;
              guides = snap.guides;
          }
        }

        setGuideLines(guides);
        replaceScene((current) => ({
          ...current,
          elements: translateSelection(action.source,action.ids,finalX-centerX,finalY-centerY,current.canvas)
        }));
        return;
      }

      if (action.kind === "resize") {
        const pointer = getScenePointer(event.clientX, event.clientY);
        if (!pointer) {
          return;
        }
        const local = unprojectVector(
          pointer.x - action.centerX,
          pointer.y - action.centerY,
          action
        );
        if (!local) return;
        replaceScene((current) => ({
          ...current,
          elements: current.elements.map((element) =>
            element.id === action.id
              ? {
                  ...element,
                  width: Math.max(1, Math.abs(local.x) * 2),
                  height: Math.max(1, Math.abs(local.y) * 2)
                }
              : element
          )
        }));
        return;
      }

      if (action.kind === "rotate") {
        const pointer = getScenePointer(event.clientX, event.clientY);
        if (!pointer) {
          return;
        }
        const local = unprojectVector(pointer.x - action.centerX, pointer.y - action.centerY, { ...action, rotation: 0 });
        if (!local) return;
        const angle = Math.atan2(local.y, local.x);
        let rotation = normalizeRotation(action.baseRotation - radiansToDegrees(angle - action.startAngle));
        const cfg = snapConfigRef.current;
        if (cfg.enabled && !event.ctrlKey && !event.metaKey) {
          rotation = normalizeRotation(snapAngle(rotation, cfg.angleStep));
        }
        replaceScene((current) => ({
          ...current,
          elements: current.elements.map((element) =>
            element.id === action.id
              ? { ...element, rotation }
              : element
          )
        }));
      }
    };

    const handleMouseUp = () => {
      const action=interactionRef.current;
      if(action?.kind==='shape' && action.pendingCopy?.hit) setSelectedId(action.pendingCopy.hit);
      if (interactionRef.current && interactionRef.current.kind !== "pan" && interactionRef.current.kind !== "marquee") {
        commitHistory(sceneRef.current);
      }
      interactionRef.current = null;
      gestureStartRef.current = null;
      setMarquee(null);
      setGuideLines([]);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!stageRef.current) {
      return;
    }
    const stage = stageRef.current;
    const frame = requestAnimationFrame(() => {
      const canvas = canvasRef.current?.getBoundingClientRect();
      if (!canvas) return;
      const viewport = stage.getBoundingClientRect();
      stage.scrollLeft += canvas.left + canvas.width / 2 - viewport.left - stage.clientWidth / 2;
      stage.scrollTop += canvas.top + canvas.height / 2 - viewport.top - stage.clientHeight / 2;
    });
    return () => cancelAnimationFrame(frame);
  }, [scene.canvas.width, scene.canvas.height, zoom]);

  async function handleImport() {
    if (!sourceContent.trim()) {
      if(!allowReplacement())return;
      const emptyScene = EMPTY_SCENE();
      commitScene(emptyScene);
      resetLayerView();
      enterGroup(null);
      setSelectedId(null);
      setWarnings([]);
      setStatus(t("statusbar.emptyLoaded"));
      return;
    }

    const base = revision.current;
    setStatus(t('statusbar.importing'));
    try {
      const data = await loadSource(sourceType,sourceContent,sourceName || `pasted.${sourceType}`);
      if (base !== revision.current || interactionRef.current || nudgeRef.current) {
        setStatus(lang === 'zh' ? '场景已更改，请重新导入。' : 'Scene changed. Import again.');
        return;
      }
      if(!allowReplacement())return;
      commitScene(data.scene);
      resetLayerView();
      enterGroup(null);
      setSelectedId(data.scene.elements[0]?.id ?? null);
      showImport(data.warnings, false);
    } catch (error) {
      const message = t('statusbar.importFailed', {msg: error instanceof Error ? error.message : String(error)});
      setWarnings([message]); setStatus(message);
    }
  }

  function showImport(messages: string[], ai: boolean) {
    setWarnings(messages);
    setLeftTab('layers');
    setStatus(t(ai ? 'statusbar.aiImported' : 'statusbar.imported'));
    window.setTimeout(fitCanvasToStage, 60);
  }

  useEffect(() => {
    if (rightTab !== "code") return;
    if (luaOnly && previewTab !== "json" && previewTab !== "lua") { setPreviewTab("lua"); return; }
    const controller = new AbortController();
    const setText = (text: string) => {
      if (previewTab === "json") setGeneratedJson(text);
      if (previewTab === "css") setGeneratedCss(text);
      if (previewTab === "lua") setGeneratedLua(text);
      if (previewTab === "svg") {
        setGeneratedSvg(text);
        setSvgExportWarning(extractSvgExportWarning(text));
      }
    };
    const cached = previewCacheRef.current[previewTab];
    if (cached?.scene === scene) {
      setText(cached.text);
      return;
    }
    setText("");
    const timer = window.setTimeout(async () => {
      try {
        const text = previewTab === "json" ? JSON.stringify(scene, null, 2)
          : await fetchTextExport(`/api/export/${previewTab}`, scene, controller.signal);
        if (controller.signal.aborted || sceneRef.current !== scene) return;
        previewCacheRef.current[previewTab] = { scene, text };
        setText(text);
      } catch (error) {
        if (!controller.signal.aborted && sceneRef.current === scene) {
          setText(error instanceof Error ? error.message : String(error));
        }
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [scene, rightTab, previewTab, previewRevision, luaOnly]);

  async function handleSaveAndApply() {
    const nextScene = {
      ...scene,
      library: {
        ...scene.library,
        savedItems: layersOf(scene).map((node): SavedLibraryItem => {
          const element=scene.elements.find(e=>e.id===node.id);
          return { id:crypto.randomUUID(), name:node.kind==="group"?node.name:getElementDisplayName(element!,scene,shapeLabels),
            category:"basic-shape", ...(node.kind==="group"?{group:copyLayers(scene,[node.id])}:{element:structuredClone(element!),layer:structuredClone(node)}) };
        })
      }
    };
    commitScene(nextScene);
    setStatus(t("statusbar.saved"));
  }

  useEffect(() => {
    saveAndApplyRef.current = handleSaveAndApply;
  }, [handleSaveAndApply]);

  // ---- WebMCP：向浏览器 AI 代理（Chrome WebMCP / ChatGPT site tools）暴露编辑器工具 ----
  const webmcpBridgeRef = useRef<() => EditorBridge>(null!);
  webmcpBridgeRef.current = () => ({
    review,
    ...createSceneDraft(sceneRef.current, {
      selection: selectionRef.current, scope: editingGroupRef.current, groupName: t('groups.defaultName'),
      create: createShape, update: (updates,current,write)=>applyElementUpdates(updates,current,write,!aiScopeRef.current),
      mask: canvasMaskOf, empty: EMPTY_SCENE, load: loadSource
    }),
    context: () => ({revision:revision.current, selection:selectionRef.current, editingGroup:editingGroupRef.current, aiScope:aiScopeRef.current,
      busy: !!(interactionRef.current || nudgeRef.current || demoLoading),
      canUndo:historyIndexRef.current > 0, canRedo:historyIndexRef.current < historyRef.current.length-1,
      playing:playing&&!reviewOpen, preview:spinePreview, time:playhead.current, duration:clip?.duration ?? null, zoom:zoomRef.current}),
    onAiEdit: setAiEdit,
    bindRevert: (handler:RevertLayerEdit)=>{revertAi.current=handler;},
    publish: draft => {
      if (draft.scene!==sceneRef.current) commitScene(draft.scene);
      if(draft.resetScope)resetLayerView();
      if (draft.background !== undefined) updateViewBackground(draft.background === TRANSPARENT_BACKGROUND
        ? {kind:'checker'} : {kind:'color',color:draft.background});
      const index = layerIndex(layersOf(sceneRef.current));
      if (draft.resetScope || (editingGroupRef.current && !index.has(editingGroupRef.current))) enterGroup(null);
      const remaining = (draft.selection ?? selectionRef.current).filter(id=>index.has(id));
      if (draft.selection || remaining.length !== selectionRef.current.length) {
        selectIds(remaining); setQuickEdit(null);
      }
      if (draft.imported) showImport(draft.imported,true);
      if (draft.cleared) { setWarnings([]); setStatus(t('statusbar.aiCleared')); }
      if (draft.previewMotion !== undefined) { setPlaying(false); seek(0); setSpinePreview(draft.previewMotion); }
      return sceneRef.current;
    },
    sampleSpine: async t => {
      const current=sceneRef.current;
      if (!current.spine) throw new Error('No bound Spine animation');
      const compiled=cachedClip?.scene===current ? cachedClip.clip : await compileSpine(current,current.spine);
      if (current!==sceneRef.current) throw new Error('Scene changed. Sample again.');
      if (Array.isArray(t)) return inspectPoses(compiled,t);
      if (!Number.isFinite(t) || t<0) throw new Error('Expected a non-negative time in seconds');
      const at=Math.min(t,compiled.duration);
      setCachedClip({scene:current,clip:compiled}); setSpinePreview(true); setPlaying(false); seek(at);
      return {time:at,duration:compiled.duration,ids:compiled.ids,poses:sampleSpine(compiled,at),events:compiled.events};
    },
    exportScene: format => fetchTextExport(`/api/export/${format}`, sceneRef.current),
    getCanvasPreview: async ({ maxSize, region, format, quality }) => {
      const current = sceneRef.current;
      const response = await fetch("/api/export/png", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scene: current })
      });
      if (!response.ok) {
        return { ok: false, error: await readApiError(response) };
      }
      try {
        const blob = await response.blob();
        const bitmap = await createImageBitmap(blob);
        try {
          const {crop,width,height}=computeCrop(bitmap.width,bitmap.height,region,maxSize);
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Canvas 2D context is unavailable");
          if (format === "jpeg") {
            context.fillStyle = "#ffffff";
            context.fillRect(0, 0, width, height);
          }
          context.drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
          return { ok: true, dataUrl: canvas.toDataURL(`image/${format}`, quality), width, height, region: crop };
        } finally {
          bitmap.close();
        }
      } catch (error) {
        return {
          ok: false,
          error: `Failed to generate canvas preview: ${error instanceof Error ? error.message : String(error)}`
        };
      }
    },
    undo: () => {
      if (historyIndexRef.current <= 0) {
        return { ok: false, error: "Nothing to undo" };
      }
      undoScene();
      return { ok: true };
    },
    redo: () => {
      if (historyIndexRef.current >= historyRef.current.length - 1) {
        return { ok: false, error: "Nothing to redo" };
      }
      redoScene();
      return { ok: true };
    }
  });

  useEffect(() => {
    return registerEditorTools(() => webmcpBridgeRef.current());
  }, []);

  async function handleTemplateUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    const content = await file.text();
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".json")) {
      setSourceType("json");
    } else if (lower.endsWith(".lua")) {
      setSourceType("lua");
    } else if (lower.endsWith(".svg")) {
      setSourceType("svg");
    } else {
      setSourceType("css");
    }
    setSourceName(file.name);
    const fileNameWithoutExt = file.name.replace(/\.[^/.]+$/, "");
    setGiaGroupName(fileNameWithoutExt);
    setSourceContent(content);
    setStatus(t("statusbar.fileRead", { name: file.name }));
    event.target.value = "";
  }

  function loadSampleScene() {
    if(!allowReplacement())return;
    const sample = buildSampleScene(shapeLabels, t("sample.sceneName"));
    commitScene(sample);
    resetLayerView();
    enterGroup(null);
    setSelectedId(null);
    setQuickEdit(null);
    setWarnings([]);
    setLeftTab("layers");
    setStatus(t("statusbar.sampleLoaded"));
    window.setTimeout(() => fitCanvasToStage(), 60);
  }

  async function copyCurrentCode() {
    if (luaOnly && previewTab !== "json" && previewTab !== "lua") { setStatus(luaOnlyHint); return; }
    const label = previewLabels[previewTab];
    const current = sceneRef.current;
    let text: string;
    try {
      const cached = previewCacheRef.current[previewTab];
      text = cached?.scene === current ? cached.text : previewTab === "json" ? JSON.stringify(current, null, 2)
        : await fetchTextExport(`/api/export/${previewTab}`, current);
    } catch (error) {
      setStatus(t("statusbar.exportFailed", { msg: error instanceof Error ? error.message : String(error) }));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setStatus(t("statusbar.copied", { label }));
    } catch {
      const helper = document.createElement("textarea");
      helper.value = text;
      document.body.appendChild(helper);
      helper.select();
      try {
        document.execCommand("copy");
        setStatus(t("statusbar.copied", { label }));
      } catch {
        setStatus(t("statusbar.copyFailed"));
      }
      document.body.removeChild(helper);
    }
  }

  function createShape(type: ShapeType, override?: ElementPatch, current = sceneRef.current): SceneElement {
    const libraryItem = current.library.baseShapePresets.find((item) => item.type === type);
    const color = override?.color ?? libraryItem?.color ?? "#4f46e5";
    const next: SceneElement = {
      id: override?.id ?? crypto.randomUUID(),
      name: override?.name ?? (type === "textbox" ? "文本" : shapeLabels[type]),
      type,
      x: override?.x ?? current.canvas.width / 2,
      y: override?.y ?? current.canvas.height / 2,
      width: override?.width ?? libraryItem?.width ?? 90,
      height: override?.height ?? libraryItem?.height ?? 90,
      rotation: normalizeRotation(override?.rotation ?? 0),
      rotationX: normalizeRotation(override?.rotationX ?? 0),
      rotationY: normalizeRotation(override?.rotationY ?? 0),
      color,
      opacity: override?.opacity ?? (type === "textbox" ? DEFAULT_TEXTBOX.textOpacity : 0.85),
      zIndex: override?.zIndex ?? current.elements.length,
      isBackground: override?.isBackground ?? false
    };
    if (type === "textbox") {
      next.textBox = {
        ...DEFAULT_TEXTBOX,
        ...override?.textBox,
        textColor: override?.textBox?.textColor ?? color,
        textOpacity: override?.textBox?.textOpacity ?? next.opacity
      };
    }
    if (type === "image") {
      next.imageAssetId = override?.imageAssetId;
      next.imageTint = override?.imageTint ?? false;
      next.imageType = resolveImageType(next.imageAssetId ? readMetaCache(next.imageAssetId) : null, override?.imageType);
      // 图元默认中性白：白色蒙版在默认深灰查看背景上直接可见，导出也是白色中性色
      next.color = override?.color ?? "#ffffff";
      next.opacity = override?.opacity ?? 1;
    }
    if (type === "prefab") {
      next.prefabId = override?.prefabId;
      next.prefabVariable = override?.prefabVariable ?? (next.prefabId ? defaultPrefabVariable(next.prefabId) : "");
      next.color = override?.color ?? "#ffffff";
      next.opacity = override?.opacity ?? 1;
    }
    if (override?.luaMask !== undefined) next.luaMask = override.luaMask === null ? null : luaMaskOf(override.luaMask);
    return next;
  }

  function addShapeToCanvas(
    type: ShapeType,
    x?: number,
    y?: number,
    override?: Partial<SceneElement>
  ): SceneElement | null {
    if (type === "other") {
      setStatus(t("statusbar.otherShape"));
      return null;
    }

    const next = createShape(type, override);
    next.x = x ?? next.x;
    next.y = y ?? next.y;

    const target=insertionTarget(sceneRef.current,selectionRef.current,editingGroupRef.current);
    commitScene(current=>insertLayers({...current,meta:{...current.meta,sourceType:"editor"}},
      {elements:[next],layers:[elementLayer(next.id)]},target.parentId,target.beforeId));
    setSelectedId(next.id);
    setStatus(t("statusbar.shapeAdded", { name: shapeLabels[type] }));
    return next;
  }

  function updateSelected(patch: Partial<SceneElement>) {
    if (!selectedId) {
      return;
    }
    updateElementById(selectedId, patch);
  }

  function updateElementById(id: string, patch: Partial<SceneElement>) {
    applyElementUpdates([{ id, patch }]);
  }

  function applyElementUpdates(updates: ElementUpdate[], current = sceneRef.current, write: (next:SceneDocument)=>void = commitScene, syncPresets = true) {
    const existing = new Map(current.elements.map((element) => [element.id, element]));
    const patches = new Map<string, ElementPatch>();
    for (const { id, patch } of updates) {
      const target = existing.get(id);
      if (!target) return { ok: false, error: `Element not found: ${id}` };
      if (patches.has(id)) return { ok: false, error: `Duplicate update id: ${id}` };
      if (patch.textBox && target.type !== "textbox") return { ok: false, error: `Element is not a textbox: ${id}` };
      if ((patch.imageAssetId !== undefined || patch.imageTint !== undefined || patch.imageType !== undefined) && target.type !== "image") {
        return { ok: false, error: `Element is not an image: ${id}` };
      }
      if ((patch.prefabId !== undefined || patch.prefabVariable !== undefined) && target.type !== "prefab") {
        return { ok: false, error: `Element is not a Prefab: ${id}` };
      }
      patches.set(id, normalizeElementPatch(patch));
    }
    let count = 0;
    let presets = current.library.baseShapePresets;
    let elements = current.elements.map((element) => {
      const patch = patches.get(element.id);
      if (!patch) return element;
      const merged = { ...element, ...patch } as SceneElement;
      if (patch.luaMask !== undefined) merged.luaMask = patch.luaMask === null ? null : luaMaskOf({ ...element.luaMask, ...patch.luaMask });
      if (merged.type === "image") {
        const requested = patch.imageType ?? (merged.imageAssetId === element.imageAssetId ? element.imageType : undefined);
        merged.imageType = resolveImageType(merged.imageAssetId ? readMetaCache(merged.imageAssetId) : null, requested);
      }
      if (merged.type === "textbox") {
        const box = { ...textBoxOf(element), ...patch.textBox };
        if (patch.color !== undefined && patch.textBox?.textColor === undefined) box.textColor = patch.color;
        if (patch.opacity !== undefined && patch.textBox?.textOpacity === undefined) box.textOpacity = patch.opacity;
        merged.textBox = box;
        merged.color = box.textColor;
        merged.opacity = box.textOpacity;
      }
      if (sameValue(element, merged)) return element;
      count += 1;
      if (syncPresets && patch.color !== undefined && patch.color !== element.color && isBasicShape(element.type)) {
        presets = syncBaseShapePresetColor(presets, element.type, patch.color);
      }
      return merged;
    });
    if (!count) return { ok: true, count: 0 };
    let updatedLayers=layersOf(current);
    if (updates.some(({ patch }) => patch.zIndex !== undefined)) {
      try { const sorted=sortLayersByElements({...current,elements}); updatedLayers=layersOf(sorted); elements=sorted.elements; }
      catch(error) {return {ok:false,error:error instanceof Error?error.message:String(error)};}
    }
    // 排序键的变化若没有改变实际层级，也属于原值更新。
    if (sameValue(elements, current.elements) && presets === current.library.baseShapePresets) return { ok: true, count: 0 };
    write({ ...current, elements, layers:updatedLayers, library: presets === current.library.baseShapePresets ? current.library
      : { ...current.library, baseShapePresets: presets } });
    return { ok: true, count };
  }

  function updateQuickEdit(patch: Partial<SceneElement>) {
    if (!quickEdit?.targetId) {
      return;
    }
    updateElementById(quickEdit.targetId, patch);
  }

  function scaleQuickEdit(factor: number) {
    if (!quickEditElement) {
      return;
    }
    updateQuickEdit({
      width: Math.max(1, quickEditElement.width * factor),
      height: Math.max(1, quickEditElement.height * factor)
    });
  }

  function moveLayer(direction: "up" | "down" | "top" | "bottom") {
    finishNudge();
    if(!selectionRef.current.length)return;
    commitScene(current=>reorderLayers(current,selectionRef.current,direction));
  }

  function moveLayerToPosition(layerNumber: number) {
    if (!selectedId) {
      return;
    }
    const result=applyElementUpdates([{id:selectedId,patch:{zIndex:Math.round(layerNumber)-1+(layerNumber > (selectedElement?.zIndex??0)+1 ? .5 : -.5)}}]);
    if(!result.ok)setStatus(result.error??"");
  }

  function removeSelected() {
    finishNudge();
    const ids=new Set(selectionRef.current);
    if(!ids.size)return;
    commitScene(current=>removeLayers(current,[...ids]));
    selectIds([]);setQuickEdit(null);setStatus(t("selection.deletedStatus",{n:ids.size}));
  }

  async function downloadExport(endpoint: string, filename: string) {
    setExportOpen(false);
    if(endpoint==="/api/export/container-node"&&!containerExportAllowed){setStatus(t("groups.containerUnsupported"));return;}
    if (luaOnly && endpoint !== "/api/export/lua" && endpoint !== "/api/export/json"
        && !(endpoint === "/api/export/container-node" && containerExportAllowed)) { setStatus(luaOnlyHint); return; }
    setStatus(t("statusbar.preparing", { name: filename }));
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scene,
        giaGroupName: ["/api/export/gia", "/api/export/lua", "/api/export/container-node"].includes(endpoint) ? giaGroupName : undefined
      })
    });
    if (!response.ok) {
      setStatus(t("statusbar.exportFailed", { msg: await readApiError(response) }));
      return;
    }

    const blob = await response.blob();
    let warning: string | null = null;
    if (endpoint === "/api/export/svg") {
      warning = extractSvgExportWarning(await blob.text());
      setSvgExportWarning(warning);
      if (warning) {
        window.alert(t("statusbar.ringSvgAlert"));
      }
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
    if (endpoint === "/api/export/lua" && scene.elements.some((element) => element.type === "other")) {
      setStatus(t("export.lua.preservedOnly"));
      setRightTab("code");
      setPreviewTab("lua");
      return;
    }
    setStatus(warning ? t("statusbar.downloadedWithRingWarning", { name: filename }) : t("statusbar.downloaded", { name: filename }));
  }

  function updateCanvasSize(field: "width" | "height", value: number) {
    commitScene((current) => {
      const nextValue = clamp(value || 1, 1, 2048);
      if (!lockAspectRatio) {
        return {
          ...current,
          canvas: {
            ...current.canvas,
            [field]: nextValue
          }
        };
      }

      const ratio = current.canvas.width / Math.max(1, current.canvas.height);
      if (field === "width") {
        return {
          ...current,
          canvas: {
            ...current.canvas,
            width: nextValue,
            height: clamp(nextValue / ratio, 1, 2048)
          }
        };
      }
      return {
        ...current,
        canvas: {
          ...current.canvas,
          height: nextValue,
          width: clamp(nextValue * ratio, 1, 2048)
        }
      };
    });
  }

  function updateViewBackground(background: CanvasViewBackground) {
    setViewBackground(background);
    persistCanvasViewBackground(background);
  }

  function handleViewBackgroundFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !file.type.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        updateViewBackground({ kind: "image", src: reader.result });
      }
    };
    reader.readAsDataURL(file);
  }

  function updateCanvasMask(patch: Partial<CanvasMask>) {
    commitScene((current) => ({
      ...current,
      canvas: {
        ...current.canvas,
        mask: { ...canvasMaskOf(current.canvas), ...patch }
      }
    }));
  }

  function scaleScene(factor: number) {
    const value = Number(factor);
    if (!Number.isFinite(value) || value <= 0 || value === 1) {
      return;
    }
    commitScene((current) => ({
      ...current,
      ...(current.spine ? {spine:scaleMotion(current.spine, current.canvas, value)} : {}),
      canvas: {
        ...current.canvas,
        width: clamp(Math.round(current.canvas.width * value), 1, 2048),
        height: clamp(Math.round(current.canvas.height * value), 1, 2048),
        mask: scaleCanvasMask(current.canvas, value)
      },
      elements: current.elements.map((element) => {
        const scaled: SceneElement = {
          ...element,
          x: Math.round(element.x * value * 100) / 100,
          y: Math.round(element.y * value * 100) / 100,
          width: Math.max(1, Math.round(element.width * value * 100) / 100),
          height: Math.max(1, Math.round(element.height * value * 100) / 100)
        };
        if (element.luaMask) scaled.luaMask = scaleLuaMask(element.luaMask, value);
        if (element.textBox) {
          scaled.textBox = {
            ...element.textBox,
            text: scaleRichTextSizes(element.textBox.text, value),
            fontSize: Math.max(1, Math.round(element.textBox.fontSize * value * 100) / 100),
            minFontSize: Math.max(1, Math.round(element.textBox.minFontSize * value * 100) / 100)
          };
        }
        return scaled;
      })
    }));
    setStatus(t("statusbar.sceneScaled", { factor: value }));
  }

  function applySceneScalePreset(factor: number) {
    setSceneScaleInput(String(factor));
    scaleScene(factor);
  }

  function handleZoomChange(value: number) {
    autoFit.current = false;
    setZoom(clamp(value, 0.25, 4));
  }

  function fitCanvasToStage() {
    autoFit.current = true;
    const stage = stageRef.current;
    if (!stage) {
      return;
    }
    const availW = stage.clientWidth - 96;
    const availH = stage.clientHeight - 96;
    if (availW <= 0 || availH <= 0) {
      return;
    }
    const { width, height } = sceneRef.current.canvas;
    setZoom(clamp(Math.min(availW / width, availH / height), 0.25, 4));
  }

  function closeHelp() {
    setHelpPage(null);
    if (helpPage !== "welcome") return;
    try {
      localStorage.setItem(TOUR_SEEN_KEY, "1");
    } catch {
      /* ignore */
    }
  }

  function openStartPanel(tab: LeftTab) {
    setLeftTab(tab);
    // The modal restores focus on close. Move to the new panel after that cleanup.
    requestAnimationFrame(() => {
      const panel = leftPanelRef.current;
      panel?.querySelector<HTMLButtonElement>(".sidebar-tabs button.active")?.focus({ preventScroll: true });
      panel?.scrollIntoView({ block: "nearest" });
    });
  }

  function beginPan(clientX: number, clientY: number) {
    const stage = stageRef.current;
    if (!stage) return;
    interactionRef.current = {
      kind: "pan",
      startX: clientX,
      startY: clientY,
      scrollLeft: stage.scrollLeft,
      scrollTop: stage.scrollTop
    };
  }

  function handleStageMouseDown(event: React.MouseEvent<HTMLDivElement>) {
    if(!stageRef.current||![0,1].includes(event.button))return;
    if((event.target as HTMLElement).closest(".shape")&&!spaceRef.current&&event.button!==1)return;
    event.preventDefault();stageRef.current.focus({preventScroll:true});finishNudge();setQuickEdit(null);
    if(spaceRef.current||event.button===1) {
      beginPan(event.clientX, event.clientY);
      return;
    }
    const pointer=getScenePointer(event.clientX,event.clientY);
    if(!pointer)return;
    gestureStartRef.current={scene:sceneRef.current,selection:[...selectionRef.current]};
    const initial=[...selectionRef.current],additive=event.shiftKey||event.ctrlKey||event.metaKey;
    interactionRef.current={kind:"marquee",startX:event.clientX,startY:event.clientY,origin:pointer,initial,additive};
    if(!additive)selectIds([]);
  }

  function startSelectionDrag(event: React.MouseEvent, element: SceneElement, wholeSelection = false) {
    if(event.button!==0||spaceRef.current)return;
    const target=wholeSelection?selectionRef.current[0]:canvasSelectionTarget(sceneRef.current,element.id,editingGroupRef.current);
    if(!target)return;
    if(!event.altKey && event.detail===2 && layersIndex.get(target)?.node.kind==="group") {
      event.preventDefault();event.stopPropagation();enterGroup(target);return;
    }
    event.preventDefault();event.stopPropagation();stageRef.current?.focus({preventScroll:true});finishNudge();setQuickEdit(null);
    if(event.shiftKey||event.ctrlKey||event.metaKey) {selectClicked(target,event);return;}
    const before=[...selectionRef.current];
    const index=layerIndex(layersOf(sceneRef.current));
    const canDragBefore=rootSelection(layersOf(sceneRef.current),before).every(id=>!index.get(id)!.locked&&index.get(id)!.visible);
    const ids=canDragBefore&&selectedLeafIds(sceneRef.current,before).includes(element.id)?before:[target];
    if(rootSelection(layersOf(sceneRef.current),ids).some(id=>index.get(id)!.locked || !index.get(id)!.visible))return;
    gestureStartRef.current={scene:sceneRef.current,selection:before};
    if(!event.altKey)selectIds(ids,target);
    const leaves=selectedLeafIds(sceneRef.current,ids);
    const source=sceneRef.current.elements,chosen=new Set(leaves);
    const bounds=selectionBounds(source.filter(e=>chosen.has(e.id)));
    const pointer=getScenePointer(event.clientX,event.clientY);
    if(bounds&&pointer)interactionRef.current={kind:"shape",ids:leaves,source,bounds,startX:pointer.x,startY:pointer.y,
      pendingCopy:event.altKey?{ids,x:event.clientX,y:event.clientY,hit:nextHit(layersAtPoint(orderedElements,index,editingGroupRef.current,pointer),selectedIdRef.current)}:undefined};
  }

  async function handleCanvasDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const savedId=event.dataTransfer.getData("application/miliastra-saved");
    if(savedId&&canvasRef.current) {
      const item=sceneRef.current.library.savedItems.find(value=>value.id===savedId);
      const point=getScenePointer(event.clientX,event.clientY);
      if(item&&point)void addSavedLibraryItem(item,point.x,point.y);
      return;
    }
    const payload = event.dataTransfer.getData("application/miliastra-shape");
    if (!payload || !canvasRef.current) {
      return;
    }

    try {
      const data = JSON.parse(payload) as { type: ShapeType; override?: Partial<SceneElement> };
      if (data.type === "prefab") {
        if (!data.override?.prefabId) return;
        const info = await getPrefabInfo(data.override.prefabId);
        if (!info.imageUrl) return;
        data.override = { ...prefabOverrides(info), ...data.override, prefabId: info.id };
      }
      if (data.type === "image" && data.override?.imageAssetId) {
        // 元数据加载后再取新增素材的默认尺寸；收藏素材已有的尺寸仍予以保留。
        let meta: SpriteMeta | null | undefined;
        try {
          meta = await loadSpriteMeta(data.override.imageAssetId);
        } catch {
          meta = readMetaCache(data.override.imageAssetId);
        }
        const size = defaultAssetSize(data.override.imageAssetId, meta);
        data.override.width ??= size.width;
        data.override.height ??= size.height;
      }
      const rect = canvasRef.current.getBoundingClientRect();
      const x = clamp((event.clientX - rect.left) / zoom, 0, scene.canvas.width);
      const y = clamp((event.clientY - rect.top) / zoom, 0, scene.canvas.height);
      const element = addShapeToCanvas(data.type, x, y, data.override);
      if (element?.type === "image") {
        setStatus(t("statusbar.assetAdded", { name: element.name }));
      }
    } catch {
      setStatus(t("statusbar.dropFailed"));
    }
  }

  function startShapeDrag(event: React.DragEvent<HTMLButtonElement>, type: ShapeType, override?: Partial<SceneElement>) {
    event.dataTransfer.setData("application/miliastra-shape", JSON.stringify({ type, override }));
  }

  function startAssetDrag(event: React.DragEvent<HTMLButtonElement>, assetId: number, label?: string) {
    const override = assetOverrides(assetId, label);
    // Drop resolves metadata before sizing; never serialize a temporary size or type from an empty cache.
    delete override.width;
    delete override.height;
    delete override.imageType;
    startShapeDrag(event, "image", override);
  }

  async function addSavedLibraryItem(item: SavedLibraryItem,x?:number,y?:number) {
    const fragment=item.group ?? {elements:item.element?[item.element]:[],layers:item.element?[item.layer??elementLayer(item.element.id)]:[]};
    try {
      for(const element of fragment.elements.filter(e=>e.type==="prefab")) {
        if(!element.prefabId || !(await getPrefabInfo(element.prefabId)).imageUrl)throw new PrefabLookupError("unavailable");
      }
    } catch(failure) {setStatus(t(`prefab.error.${failure instanceof PrefabLookupError ? failure.kind : "unavailable"}`));return;}
    const bounds=selectionBounds(fragment.elements);
    const current=sceneRef.current;
    const dx=(x??current.canvas.width/2)-(bounds?bounds.x+bounds.width/2:0);
    const dy=(y??current.canvas.height/2)-(bounds?bounds.y+bounds.height/2:0);
    const cloned=cloneLayers(fragment,()=>crypto.randomUUID(),dx,dy);
    const target=insertionTarget(current,selectionRef.current,editingGroupRef.current);
    layerAction(()=>insertLayers(current,cloned,target.parentId,target.beforeId),cloned.layers.map(node=>node.id));
  }

  const savedLibrary = scene.library.savedItems ?? [];
  const exportFileName = giaGroupName.trim() || formatGiaGroupName(new Date());
  const isMac = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform);
  const saveShortcut = isMac ? "⌘S" : "Ctrl+S";

  // Keep the list mounted across tabs without rebuilding every row on playback ticks.
  const layerTree = useMemo(() => <LayerTree scene={scene} selected={selectedIds} active={leftTab==='layers'}
    hoveredId={hoveredShape} onHover={setHoveredRow} onMenu={openLayerMenu} renameRequest={renameRequest}
    changedIds={changedLayers} aiScope={aiScope} resetKey={layerReset} showChangesRequest={showChangesRequest}
    onSelect={(id,event,order)=>selectClicked(id,event,true,order)}
    onEnter={enterGroup} onPatch={(id,patch)=>{
      const flag=patch.visible!==undefined?'visible':patch.locked!==undefined?'locked':null;
      if(flag && selectedIds.has(id))setLayerFlag(flag);
      else layerAction(()=>patchLayer(sceneRef.current,id,patch));
    }}
    onMove={(ids,parent,before)=>layerAction(()=>moveLayers(sceneRef.current,ids,parent,before),ids)} />,
    [scene,selectedIds,leftTab,hoveredShape,renameRequest,changedLayers,aiScope,layerReset,showChangesRequest,editingGroup,lang]);

  return (
    <div className="app-shell" onClick={() => setQuickEdit(null)}>
      <header className="topbar">
        <div className="topbar-group">
          <div className="brand" title={t("brand.title")}>
            <span className="brand-mark">
              <Icon name="sparkle" size={13} />
            </span>
            <span className="brand-name">{t("brand.name")}</span>
          </div>
          <span className="divider" />
          <button className="icon-btn" onClick={undoScene} disabled={!historyState.canUndo} title={t("topbar.undoShort")}>
            <Icon name="undo" size={15} />
          </button>
          <button className="icon-btn" onClick={redoScene} disabled={!historyState.canRedo} title={t("topbar.redoShort")}>
            <Icon name="redo" size={15} />
          </button>
        </div>

        <div className="topbar-group topbar-center">
          <label className="doc-name" title={t("topbar.docName")}>
            <Icon name="artboard" size={13} />
            <input
              value={giaGroupName}
              onChange={(event) => setGiaGroupName(event.target.value)}
              placeholder={formatGiaGroupName(new Date())}
              spellCheck={false}
            />
          </label>
        </div>

        <div className="topbar-group topbar-actions">
          <button className="btn btn-primary" onClick={handleSaveAndApply} title={t("topbar.saveShort", { mod: isMac ? "⌘" : "Ctrl+" })}>
            <Icon name="save" size={13} />
            <span>{t("topbar.save")}</span>
            <kbd className="btn-kbd">{saveShortcut}</kbd>
          </button>
          <div className="menu-wrap" data-tour="export">
            <button ref={exportButtonRef}
              className="btn btn-ghost"
              onClick={(event) => {
                event.stopPropagation();
                setExportOpen((value) => !value);
              }}
            >
              <Icon name="download" size={13} />
              <span>{t("topbar.export")}</span>
              <Icon name="chevronDown" size={11} />
            </button>
            {exportOpen ? (
              <div className="menu" onClick={(event) => event.stopPropagation()}>
                {EXPORT_FORMATS.map((item) => {
                  const containerBlocked=item.endpoint==="/api/export/container-node"&&!containerExportAllowed;
                  const blocked = containerBlocked || (luaOnly && !LUA_SAFE_ENDPOINTS.has(item.endpoint)
                    && !(item.endpoint === "/api/export/container-node" && containerExportAllowed));
                  return (
                    <button
                      key={item.endpoint}
                      className="menu-item"
                      disabled={blocked}
                      title={containerBlocked ? t("groups.containerUnsupported") : blocked ? luaOnlyHint : undefined}
                      onClick={() => downloadExport(item.endpoint, `${exportFileName}${item.suffix ?? ""}.${item.ext}`)}
                    >
                      <Icon name="download" size={14} />
                      <div>
                        <strong>{item.labelKey ? t(item.labelKey) : item.label}</strong>
                        <span>{t(item.descKey)}</span>
                      </div>
                    </button>
                  );
                })}
                <button className="menu-item" aria-haspopup="dialog" aria-label={t("luaDialog.open")}
                  onClick={() => { setExportOpen(false); setLuaDialogOpen(true); }}>
                  <Icon name="copy" size={14} />
                  <div>
                    <strong>{t("luaDialog.open")}</strong>
                    <span>{t("luaDialog.openDesc")}</span>
                  </div>
                </button>
              </div>
            ) : null}
          </div>
          <span className="divider" />
          <a className="btn btn-tonal fitting-link" href="https://qx-img.070077.xyz/" target="_blank" rel="noreferrer">
            <Icon name="image" size={14} /><span>{t("tools.fitting")}</span>
          </a>
          <button className="btn btn-ghost btn-text-icon" onClick={() => setHelpPage("start")} aria-haspopup="dialog" title={t("topbar.helpTitle")}>
            <Icon name="help" size={13} />
            <span>{t("topbar.help")}</span>
          </button>
          <a className="icon-btn" href="https://github.com/1475505/Miliastra-image-editor-webui" target="_blank" rel="noreferrer" title={t("topbar.github")}>
            <Icon name="github" size={15} />
          </a>
          <a className="icon-btn" href="https://ugc.070077.xyz" target="_blank" rel="noreferrer" title={t("topbar.docs")}>
            <Icon name="book" size={15} />
          </a>
          <span className="divider" />
          <button className="icon-btn lang-toggle" onClick={toggleLang} title={t("topbar.lang")} aria-label={t("topbar.lang")}>
            <span className="lang-toggle-text">{lang === "zh" ? "EN" : "中"}</span>
          </button>
        </div>
      </header>

      <main className="workspace">
        <aside ref={leftPanelRef} className="sidebar sidebar-left" data-tour="left-panel">
          <div className="sidebar-tabs">
            <div className="seg">
              <button className={leftTab === "layers" ? "active" : ""} onClick={() => setLeftTab("layers")}>
                <Icon name="layers" size={13} />
                <span>{t("tab.layers")}</span>
                {(aiEdit || aiScope) && leftTab!=='layers' && <Sparkles size={12} aria-label={lang==='zh'?'AI 图层':'AI layers'}/>}
              </button>
              <button className={leftTab === "library" ? "active" : ""} onClick={() => setLeftTab("library")}>
                <Icon name="layoutGrid" size={13} />
                <span>{t("tab.library")}</span>
              </button>
              <button className={leftTab === "import" ? "active" : ""} onClick={() => setLeftTab("import")}>
                <Icon name="upload" size={13} />
                <span>{t("tab.import")}</span>
              </button>
            </div>
          </div>

          <div className="layers-workspace" style={{display:leftTab==='layers'?'contents':'none'}}>
              <div className="layers-panel-head">
                <div className="group-toolbar" role="group" aria-label={t("groups.actions")}>
                  <span className="layer-total">{t('tab.layers')} <small>{layersIndex.size}</small></span>
                  <button className="layer-tool-button" disabled={!layerState.canGroup} onClick={groupSelected}
                    aria-label={t('groups.group')} title={`${t("groups.group")} · ${t("groups.hint")}`}>
                    <Group size={15}/>
                  </button>
                  <button className="layer-tool-button" disabled={!layerState.canUngroup} onClick={ungroupSelected}
                    aria-label={t('groups.ungroup')} title={t('groups.ungroup')}>
                    <Ungroup size={15}/>
                  </button>
                  <button className="layer-tool-button" title={t("groups.new")} aria-label={t("groups.new")}
                    onClick={()=>{const id=crypto.randomUUID();const target=insertionTarget(sceneRef.current,selectionRef.current,editingGroupRef.current);
                      layerAction(()=>insertLayers(sceneRef.current,{elements:[],layers:[{id,kind:"group",name:t("groups.defaultName"),visible:true,locked:false,children:[]}]},target.parentId,target.beforeId),[id]);}}>
                    <FolderPlus size={16}/>
                  </button>
                </div>
                {aiScope && <AiScopeStrip name={scopedLayer?.kind==='group'?scopedLayer.name:null} clear={()=>setAiScope(null)} reveal={()=>revealLayers([aiScope])}/>}
                {aiEdit && <LayerReview key={aiEdit.editId} edit={aiEdit} dismiss={()=>setAiEdit(null)}
                  showChanges={()=>setShowChangesRequest(n=>n+1)}
                  revert={async id=>{
                    if(!revertAi.current)return {ok:false,error:lang==='zh'?'修改记录已失效':'Edit expired'};
                    const result=await revertAi.current(id);
                    if(result.ok)setAiEdit(current=>current?.editId===id?null:current);
                    return result;
                  }}/>}
              </div>
              {sceneLayers.length === 0 ? (
                <div className="panel-scroll"><div className="empty-box">
                  <div className="empty-box-icon">
                    <Icon name="layers" size={18} />
                  </div>
                  <strong>{t("layers.empty.title")}</strong>
                  <p>{t("layers.empty.desc")}</p>
                  <div className="empty-box-actions">
                    <button className="btn btn-primary" onClick={() => setLeftTab("library")}>{t("layers.empty.browse")}</button>
                    <button className="btn btn-ghost" onClick={() => setLeftTab("import")}>{t("layers.empty.import")}</button>
                  </div>
                </div></div>
              ) : layerTree}
          </div>
          {leftTab === 'layers' ? null : leftTab === "library" ? (
            <div className="panel-scroll stack">
              <div className="field">
                <span className="asset-category-heading">
                  {t("library.category")}
                  {!isPrefabGroup ? <button type="button" className="asset-retry" disabled={assetLoading} onClick={() => void reloadAssetCatalog(true)}>
                    {t("library.refresh")}
                  </button> : null}
                </span>
                <select
                  aria-label={t("library.category")}
                  value={activeAssetGroup?.key ?? ""}
                  onChange={(event) => selectAssetGroup(event.target.value)}
                  disabled={!assetGroups.length}
                >
                  {assetGroups.length ? (
                    assetGroups.map((group) => (
                      <option key={group.key} value={group.key}>{group.label}{group.key === "prefab" ? "" : ` · ${group.ids.length}`}</option>
                    ))
                  ) : (
                    <option value="">{assetLoading ? t("library.loading") : t("library.loadFailed")}</option>
                  )}
                </select>
              </div>

              {assetError && !isPrefabGroup ? (
                <div className="tip-box asset-error">
                  <span>{assetError}</span>
                  <button type="button" onClick={() => void reloadAssetCatalog(true)}>
                    {t("library.retry")}
                  </button>
                </div>
              ) : null}

              {isPrefabGroup ? <PrefabLibraryPanel onAdd={(info) => void addPrefabToCanvas(info)} onDrag={(event, info) => startShapeDrag(event, "prefab", prefabOverrides(info))} /> : null}
              {isSpriteGroup ? (
                <>
                  {hasToneSplit ? (
                    <div className="asset-tones">
                      <button
                        type="button"
                        className={`asset-tone ${assetTone === "all" ? "is-active" : ""}`}
                        onClick={() => selectAssetTone("all")}
                      >
                        {t("library.toneAll")} {activeAssetGroup?.ids.length ?? 0}
                      </button>
                      {toneBuckets.map((bucket) => {
                        const key = bucket.tone ?? "flat";
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`asset-tone ${assetTone === key ? "is-active" : ""}`}
                            onClick={() => selectAssetTone(key)}
                          >
                            {toneLabel(bucket.tone)} {toneBucketCount(bucket)}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="field-hint">{t("library.toneFlat")}</div>
                  )}

                  {assetTone === "mono" ? (
                    <div className="field-hint">{t("library.toneMonoHint")}</div>
                  ) : null}

                  {hasAssetUses && Object.keys(assetCatalog?.useTaxonomy.filters ?? {}).length ? (
                    <label className="field">
                      <span>{t("library.use")}</span>
                      <select value={assetUse} onChange={(event) => setAssetUse(event.target.value)}>
                        <option value="all">{t("library.allUses")}</option>
                        {assetCatalog?.useTaxonomy.groups.map((group) => (
                          <optgroup key={group.id} label={group.label}>
                            {Object.entries(assetCatalog.useTaxonomy.filters ?? {})
                              .filter(([, definition]) => definition.group === group.id)
                              .map(([code, definition]) => (
                                <option key={code} value={code}>{definition.label} · {assetUseCounts.get(code) ?? 0}</option>
                              ))}
                          </optgroup>
                        ))}
                      </select>
                    </label>
                  ) : null}

                  <input
                    value={assetQuery}
                    onChange={(event) => setAssetQuery(event.target.value)}
                    placeholder={t("library.searchPlaceholder")}
                    aria-label={t("library.searchPlaceholder")}
                  />
                  <div className="field-hint">{t("library.matchCount", { n: filteredAssetIds.length })}</div>

                  <div className="asset-grid" onScroll={handleAssetGridScroll}>
                    {visibleAssetIds.map((id) => {
                      const isMono = assetToneById.get(id) === "mono";
                      const stretchPreviewUrl = assetCatalog?.assets[id]?.stretchPreviewUrl;
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`asset-card ${selectedAssetId === id ? "is-selected" : ""} ${isMono ? "is-mono" : ""} ${stretchPreviewUrl ? "is-stretchable" : ""}`}
                          onClick={() => selectAsset(id)}
                          draggable
                          onDragStart={(event) => startAssetDrag(event, id, activeAssetGroup?.label)}
                          onDoubleClick={() => addAssetToCanvas(id, activeAssetGroup?.label)}
                          title={`${id} · ${assetCatalog?.assets[id]?.description || t("library.dragHint")}`}
                        >
                          <span className="asset-thumb">
                            <LibraryAssetThumbnail key={stretchPreviewUrl} assetId={id} previewUrl={stretchPreviewUrl} />
                          </span>
                          <span className="asset-id">{id}</span>
                        </button>
                      );
                    })}
                    {!visibleAssetIds.length ? (
                      <div className="tip-box asset-empty">{assetLoading ? t("library.loading") : t("library.empty")}</div>
                    ) : null}
                  </div>

                  {selectedAssetId ? (
                    <div className="asset-detail">
                      <div className="asset-detail-head">
                        <strong>{selectedAssetId}</strong>
                        <span>{assetCatalog?.assets[selectedAssetId]?.groupLabel ?? activeAssetGroup?.label}</span>
                      </div>
                      {assetCatalog?.assets[selectedAssetId]?.description ? (
                        <p className="asset-description">{assetCatalog.assets[selectedAssetId].description}</p>
                      ) : null}
                      <div className="asset-use-tags">
                        {(assetCatalog?.assets[selectedAssetId]?.uses ?? []).map((code) => (
                          <span key={code}>{assetCatalog?.useTaxonomy.uses[code]?.label ?? code}</span>
                        ))}
                      </div>
                      <div className="asset-detail-meta">
                        {assetMeta?.status === "loading" ? <span>{t("library.metaLoading")}</span> : null}
                        {assetMeta?.status === "missing" ? <span>{t("library.metaMissing")}</span> : null}
                        {assetMeta?.status === "error" ? (
                          <span className="asset-meta-error">
                            {t("library.metaFailed")}
                            <button
                              type="button"
                              className="asset-retry"
                              onClick={() => {
                                if (selectedAssetId) {
                                  selectAsset(selectedAssetId);
                                }
                              }}
                            >
                              {t("library.retry")}
                            </button>
                          </span>
                        ) : null}
                        {assetMeta?.status === "ready" && assetMeta.meta ? (
                          <>
                            <span>
                              {Math.round(assetMeta.meta.width)} × {Math.round(assetMeta.meta.height)}
                            </span>
                            <span>
                              {assetMeta.meta.stretchable ? t("library.metaStretchable") : t("library.metaFlat")}
                            </span>
                          </>
                        ) : null}
                      </div>
                    </div>
                  ) : (
                    <div className="field-hint">{t("library.selectHint")}</div>
                  )}
                </>
              ) : null}

              {activeAssetGroup?.key === "basic-shape" ? (
                <div className="library-grid">
                  {baseShapePresets.map((item) => (
                    <button
                      key={item.type}
                      className="library-card"
                      draggable
                      onDragStart={(event) => startShapeDrag(event, item.type)}
                      onDoubleClick={() => addShapeToCanvas(item.type)}
                      title={t("library.dragHint")}
                    >
                      <ShapeGlyph type={item.type} color={item.color} />
                      <strong>{shapeLabels[item.type]}</strong>
                    </button>
                  ))}
                </div>
              ) : null}

              <div className="section-head">
                <span>{t("library.saved")}</span>
                <em>{t("library.savedCount", { count: savedLibrary.length })}</em>
              </div>
              <div className="saved-list">
                {savedLibrary.length === 0 ? (
                  <div className="tip-box">{t("library.savedEmpty")}</div>
                ) : (
                  savedLibrary.map((item) => (
                    <button
                      key={item.id}
                      className="saved-item"
                      draggable
                      onDragStart={event=>event.dataTransfer.setData("application/miliastra-saved",item.id)}
                      onDoubleClick={()=>void addSavedLibraryItem(item)}
                    >
                      {item.element ? <ShapeGlyph type={item.element.type} color={item.element.color} assetId={item.element.imageAssetId} tint={item.element.imageTint} prefabId={item.element.prefabId}
                        imageType={item.element.imageType} width={item.element.width} height={item.element.height} /> : <Icon name="layers" size={24} />}
                      <div className="layer-info">
                        <strong>{item.name}</strong>
                        <span>
                          {item.element ? `${Math.round(item.element.width)} × ${Math.round(item.element.height)}` : t("groups.count",{n:item.group?.elements.length??0})}
                        </span>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="panel-scroll stack">
                <div className="tip-box">
                  {t("import.tip")}
                </div>
                <a className="resource-link" href="https://qx-img.070077.xyz/" target="_blank" rel="noreferrer">
                  <Icon name="image" size={18} />
                  <span><strong>{t("tools.fitting")}</strong><small>{t("tools.fittingHint")}</small></span>
                  <span aria-hidden="true">↗</span>
                </a>
                <label className="field">
                  <span>{t("import.format")}</span>
                  <select value={sourceType} onChange={(event) => setSourceType(event.target.value as SourceType)}>
                    <option value="svg">SVG</option>
                    <option value="css">CSS</option>
                    <option value="json">JSON</option>
                    <option value="lua">Lua</option>
                  </select>
                </label>
                {sourceType === "lua" ? <div className="tip-box">{t("import.luaHint")}</div> : null}
                <label className="upload-box">
                  <input type="file" accept=".css,.json,.svg,.lua,text/css,application/json,image/svg+xml,text/plain" onChange={handleTemplateUpload} />
                  <Icon name="upload" size={16} />
                  <strong>{t("import.upload")}</strong>
                  <span>.svg / .css / .json / .lua</span>
                </label>
                <label className="field field-grow">
                  <span>{t("import.paste")}</span>
                  <textarea
                    value={sourceContent}
                    onChange={(event) => setSourceContent(event.target.value)}
                    placeholder={t("import.pastePlaceholder")}
                  />
                </label>
                {warnings.length > 0 ? (
                  <div className="message-box warning">
                    {warnings.map((warning) => (
                      <p key={warning}>{warning}</p>
                    ))}
                  </div>
                ) : null}
                <button className="btn btn-ghost" onClick={loadSampleScene}>
                  <Icon name="image" size={13} />
                  <span>{t("import.sample")}</span>
                </button>
              </div>
              <div className="sidebar-footer">
                <button className="btn btn-primary btn-block" onClick={handleImport}>
                  {t("import.submit")}
                </button>
              </div>
            </>
          )}
        </aside>

        <section className={`canvas-area${clip ? ' with-motion' : ''}`} data-tour="canvas">
          {spineDialog && <SpinePanel scene={scene} zh={lang==='zh'} apply={applySpine} close={()=>setSpineDialog(false)}/>}
          {reviewOpen && <ArtReviewPanel scene={scene} store={review} selection={selectionIds} initial={reviewPosition.current}
            close={position=>{reviewPosition.current=position;setReviewOpen(false);}}
            reveal={ids=>{setPlaying(false);setSpinePreview(false);enterGroup(null);revealLayers(ids);}}/>}
          <div className="canvas-toolbar">
            <ReviewButton store={review} disabled={demoLoading} open={()=>{finishNudge();setReviewOpen(true);}}/>
            <button className="tool-toggle motion-launch" title={lang === 'zh' ? '给现有图层做动画，也可以交给 AI 编辑' : 'Animate existing layers yourself or with AI'} onClick={()=>setSpineDialog(true)}><Icon name="motion" size={16}/>{lang === 'zh' ? '图层动画' : 'Layer animation'}</button>
            {spineError && <span role="alert">{spineError}</span>}
            <button className="icon-btn" onClick={() => handleZoomChange(zoom - 0.1)} disabled={zoom <= 0.25} title={t("canvas.zoomOut")}>
              <Icon name="minus" size={13} />
            </button>
            <button className="zoom-display" onClick={() => handleZoomChange(1)} title={t("canvas.zoomReset")}>
              {Math.round(zoom * 100)}%
            </button>
            <button className="icon-btn" onClick={() => handleZoomChange(zoom + 0.1)} disabled={zoom >= 4} title={t("canvas.zoomIn")}>
              <Icon name="plus" size={13} />
            </button>
            <span className="divider" />
            <button className="icon-btn" onClick={fitCanvasToStage} title={t("canvas.fit")}>
              <Icon name="fit" size={14} />
            </button>
            <span className="divider" />
            <button
              className={`tool-toggle ${snapConfig.enabled ? "active" : ""}`}
              onClick={() => setSnapConfig((c) => ({ ...c, enabled: !c.enabled }))}
              title={t("canvas.snapTitle")}
            >
              <Icon name="magnet" size={13} />
              <span>{t("canvas.snap")}</span>
            </button>
            <label className="tool-field" title={t("canvas.gridTitle")}>
              <span>{t("canvas.grid")}</span>
              <input
                type="number"
                min="0"
                max="64"
                step="1"
                value={snapConfig.gridSize}
                onChange={(event) => setSnapConfig((c) => ({ ...c, gridSize: Number(event.target.value) }))}
              />
              <em>px</em>
            </label>
            <label className="tool-field" title={t("canvas.angleTitle")}>
              <span>{t("canvas.angle")}</span>
              <input
                type="number"
                min="0"
                max="90"
                step="5"
                value={snapConfig.angleStep}
                onChange={(event) => setSnapConfig((c) => ({ ...c, angleStep: Number(event.target.value) }))}
              />
              <em>°</em>
            </label>
          </div>

          {editingGroup && !posedLeaves && <div className="group-breadcrumb" aria-label={t("groups.enter")}>
            <button onClick={()=>enterGroup(null)}>{t("groups.root")}</button>
            {groupPath.map(node=><span key={node.id}><ChevronRight size={12}/><button onClick={()=>enterGroup(node.id)}>{node.kind==="group"?node.name:node.id}</button></span>)}
            <button aria-pressed={solo} title={lang==='zh'?'只看当前组':'Show only this group'} aria-label={lang==='zh'?'只看当前组':'Show only this group'} onClick={()=>setSolo(!solo)}><Scan size={14}/></button>
            <button aria-label={lang==='zh'?'退出组':'Exit group'} title={lang==='zh'?'退出组':'Exit group'} onClick={()=>enterGroup(layersIndex.get(editingGroup)?.parentId??null)}><X size={14}/></button>
          </div>}
          <div
            ref={stageRef}
            tabIndex={0}
            aria-label={t("selection.canvasLabel")}
            className={`canvas-stage${spacePanning ? " is-panning" : ""}`}
            onMouseDown={handleStageMouseDown}
            onAuxClick={event => { if(event.button===1)event.preventDefault(); }}
          >
            <div
              className="canvas-sizer"
              style={{
                width: `max(${scene.canvas.width * zoom + 80}px, 100%)`,
                height: `max(${scene.canvas.height * zoom + 80}px, 100%)`
              }}
            >
              <div
                ref={canvasRef}
                className={`canvas${viewBackground.kind === "checker" ? " is-transparent" : ""}`}
                style={{
                  width: scene.canvas.width,
                  height: scene.canvas.height,
                  ...viewBackgroundCss(viewBackground, zoom),
                  overflow: poses.length ? 'clip' : undefined,
                   transform: `scale(${zoom})`,
                    "--editor-pixel": `${1 / zoom}px`,
                    transformOrigin: "center center"
                  } as React.CSSProperties}
                onDragOver={(event) => event.preventDefault()}
                onDrop={handleCanvasDrop}
              >
                {!!poses.length && <svg width="0" height="0" aria-hidden="true" style={{position:'absolute'}}><defs>{poses.map((p,i)=><filter colorInterpolationFilters="sRGB" key={i} id={`spine-tint-${i}`}><feComponentTransfer>
                  <feFuncR type="linear" slope={p[6]}/><feFuncG type="linear" slope={p[7]}/><feFuncB type="linear" slope={p[8]}/></feComponentTransfer></filter>)}</defs></svg>}
                {drawnElements.map((base) => {
                  const leaf=posedLeaves?.get(base.id);
                  const pose=leaf?.index!==undefined ? poses[leaf.index] : undefined;
                  const fill=pose && leaf?.index!==undefined && clip?.fills?.[clip.ids[leaf.index]];
                  const element=fill && base.luaMask && fillLeaves.has(base.id) ? {...base,luaMask:{...base.luaMask,fillAmount:pose[9]}} : base;
                  return (
                  <div
                    key={element.id}
                    data-element-id={element.id}
                    className={`shape shape-${element.type}${!posedLeaves && editingGroup && !layerInScope(layersIndex,element.id,editingGroup) ? solo?' outside-solo':' outside-focus':''}`}
                    style={{ left: element.x, top: element.y, width: element.width, height: element.height,
                      transform: "translate(-50%, -50%)", zIndex: element.zIndex,
                      ...poseStyle(element,scene.canvas.width,scene.canvas.height,leaf,poses), ...(fill ? {opacity:1} : {}),
                      pointerEvents: posedLeaves || canvasTargets.get(element.id)===null ? "none" : undefined }}
                    onMouseDown={event => startSelectionDrag(event,element)}
                    onMouseEnter={()=>{if(!interactionRef.current)setHoveredShape(canvasTargets.get(element.id)??null);}}
                    onMouseLeave={()=>setHoveredShape(null)}
                    onDoubleClick={event=>{event.stopPropagation();if(event.altKey)return;
                      const target=canvasSelectionTarget(sceneRef.current,element.id,editingGroupRef.current);
                      const node=target?layersIndex.get(target)?.node:null;
                      if(node?.kind==="group")enterGroup(node.id);
                      else if(layersIndex.get(element.id)?.parentId)enterGroup(layersIndex.get(element.id)!.parentId);
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      const target=canvasSelectionTarget(sceneRef.current,element.id,editingGroupRef.current);
                      if(!target)return;
                      openLayerMenu(target,event.clientX,event.clientY,true);
                    }}
                  >
                    <LuaMaskPreview element={!multiSelected && maskDraft?.id === element.id && maskDraft.source === element && selectedId === element.id && rightTab === "props" && propsView === "element" && elementTab === "advanced"
                      ? { ...element, luaMask: maskDraft.mask } : element} appearance={shapeStyle(element)} zoom={zoom}
                      parentScale={pose ? { x: Math.hypot(pose[0], pose[1]), y: Math.hypot(pose[2], pose[3]) } : undefined}
                      editing={!multiSelected && selectedId === element.id && rightTab === "props" && propsView === "element" && elementTab === "advanced"}
                      guides={showMaskGuides && !multiSelected && selectedId === element.id && rightTab === "props" && propsView === "element" && elementTab === "advanced"}>
                    {element.type === "triangle" ? <div className="triangle-fill" style={{ background: element.color }} /> : null}
                    {element.type === "four_point_star" ? <div className="star star-four" style={{ background: element.color }} /> : null}
                    {element.type === "five_point_star" ? <div className="star star-five" style={{ background: element.color }} /> : null}
                    {element.type === "textbox" ? <TextBoxPreview element={element} /> : null}
                    {element.type === "image" && element.imageAssetId ? (
                      <AssetSprite assetId={element.imageAssetId} tint={element.imageTint} color={element.color}
                        imageType={element.imageType} width={element.width} height={element.height} />
                    ) : null}
                    {element.type === "prefab" && element.prefabId ? <PrefabSprite prefabId={element.prefabId} color={element.color} /> : null}
                    </LuaMaskPreview>
                    <div hidden={!!posedLeaves} className={`shape-interaction ${selectedLeafSet.has(element.id) ? "is-selected" : ""}`}
                      style={{ display:posedLeaves ? 'none' : undefined, transform: rotationCss(element), pointerEvents: canvasTargets.get(element.id) === null ? "none" : undefined }}>
                    {!multiSelected && selectedId === element.id && !layersIndex.get(element.id)?.locked && canvasTargets.get(element.id) !== null ? (
                      <>
                        <div className="rotate-stem" />
                        <div className="transform-handle rotate-handle"
                          onMouseDown={(event) => {
                            if (event.button !== 0 || spaceRef.current) {
                              return;
                            }
                            event.stopPropagation();
                            event.preventDefault();finishNudge();gestureStartRef.current={scene:sceneRef.current,selection:[...selectionRef.current]};
                            const pointer = getScenePointer(event.clientX, event.clientY);
                            if (!pointer) {
                              return;
                            }
                            const local = unprojectVector(pointer.x - element.x, pointer.y - element.y, { ...element, rotation: 0 });
                            if (!local) return;
                            interactionRef.current = {
                              kind: "rotate",
                              id: element.id,
                              centerX: element.x,
                              centerY: element.y,
                              baseRotation: element.rotation,
                              rotationX: element.rotationX ?? 0,
                              rotationY: element.rotationY ?? 0,
                              startAngle: Math.atan2(local.y, local.x)
                            };
                          }}
                        />
                        <div className="transform-handle scale-handle"
                          onMouseDown={(event) => {
                            if (event.button !== 0 || spaceRef.current) {
                              return;
                            }
                            event.stopPropagation();
                            event.preventDefault();finishNudge();gestureStartRef.current={scene:sceneRef.current,selection:[...selectionRef.current]};
                            interactionRef.current = {
                              kind: "resize",
                              id: element.id,
                              centerX: element.x,
                              centerY: element.y,
                              rotation: element.rotation,
                              rotationX: element.rotationX ?? 0,
                              rotationY: element.rotationY ?? 0
                            };
                          }}
                        />
                      </>
                    ) : null}
                    </div>
                  </div>
                );})}
                {!posedLeaves && hoveredBounds && <div className="layer-hover-outline" aria-hidden="true" style={{left:hoveredBounds.x,top:hoveredBounds.y,width:hoveredBounds.width,height:hoveredBounds.height}}/>}
                {!posedLeaves && multiSelected && selectedBounds ? <div className="multi-selection-bounds" aria-label={t("selection.move")}
                  onMouseDown={event=>startSelectionDrag(event,selectedElements[0],true)}
                  onContextMenu={event=>{event.preventDefault(); openLayerMenu(selectionIds[0],event.clientX,event.clientY,true);}}
                  style={{left:selectedBounds.x,top:selectedBounds.y,width:selectedBounds.width,height:selectedBounds.height,
                    pointerEvents:rootSelection(sceneLayers,selectionIds.filter(id=>layersIndex.has(id))).some(id=>layersIndex.get(id)!.locked||!layersIndex.get(id)!.visible)?"none":"auto",cursor:"move"}} /> : null}
                {marquee ? <div className="selection-marquee" aria-hidden="true" style={{left:marquee.x,top:marquee.y,width:marquee.width,height:marquee.height}} /> : null}
                {guideLines.map((guide, index) =>
                  guide.orientation === "vertical" ? (
                    <div
                      key={`guide-v-${index}`}
                      className="snap-guide snap-guide-vertical"
                      style={{ left: `${guide.position}px` }}
                    />
                  ) : (
                    <div
                      key={`guide-h-${index}`}
                      className="snap-guide snap-guide-horizontal"
                      style={{ top: `${guide.position}px` }}
                    />
                  )
                )}
                {canvasMask.enabled && canvasMask.previewOnCanvas && (propsView === "canvas" || !selectedElement) ? (
                  <svg
                    className="canvas-mask-preview"
                    width={scene.canvas.width}
                    height={scene.canvas.height}
                    viewBox={`0 0 ${scene.canvas.width} ${scene.canvas.height}`}
                    aria-hidden="true"
                  >
                    <defs>
                      <mask id="canvas-mask-cutout">
                        <rect width={scene.canvas.width} height={scene.canvas.height} fill="white" />
                        {canvasMask.shapeType === 2 ? (
                          <ellipse
                            cx={scene.canvas.width / 2 + canvasMask.x}
                            cy={scene.canvas.height / 2 - canvasMask.y}
                            rx={canvasMaskWidth / 2}
                            ry={canvasMaskHeight / 2}
                            fill="black"
                          />
                        ) : (
                          <rect
                            x={scene.canvas.width / 2 + canvasMask.x - canvasMaskWidth / 2}
                            y={scene.canvas.height / 2 - canvasMask.y - canvasMaskHeight / 2}
                            width={canvasMaskWidth}
                            height={canvasMaskHeight}
                            fill="black"
                          />
                        )}
                      </mask>
                    </defs>
                    {/* 遮罩外压暗 */}
                    <rect
                      width={scene.canvas.width}
                      height={scene.canvas.height}
                      fill="rgba(17, 24, 39, 0.32)"
                      mask="url(#canvas-mask-cutout)"
                    />
                    {/* 遮罩边界：深色虚线 + 内层白线 */}
                    {canvasMask.shapeType === 2 ? (
                      <ellipse
                        cx={scene.canvas.width / 2 + canvasMask.x}
                        cy={scene.canvas.height / 2 - canvasMask.y}
                        rx={canvasMaskWidth / 2}
                        ry={canvasMaskHeight / 2}
                        fill="none"
                        stroke="rgba(15, 23, 42, 0.85)"
                        strokeWidth="1.5"
                        strokeDasharray="6 4"
                      />
                    ) : (
                      <rect
                        x={scene.canvas.width / 2 + canvasMask.x - canvasMaskWidth / 2}
                        y={scene.canvas.height / 2 - canvasMask.y - canvasMaskHeight / 2}
                        width={canvasMaskWidth}
                        height={canvasMaskHeight}
                        fill="none"
                        stroke="rgba(15, 23, 42, 0.85)"
                        strokeWidth="1.5"
                        strokeDasharray="6 4"
                      />
                    )}
                    {canvasMask.shapeType === 2 ? (
                      <ellipse
                        cx={scene.canvas.width / 2 + canvasMask.x}
                        cy={scene.canvas.height / 2 - canvasMask.y}
                        rx={canvasMaskWidth / 2 - 1}
                        ry={canvasMaskHeight / 2 - 1}
                        fill="none"
                        stroke="rgba(255, 255, 255, 0.7)"
                        strokeWidth="1"
                      />
                    ) : (
                      <rect
                        x={scene.canvas.width / 2 + canvasMask.x - canvasMaskWidth / 2 + 1}
                        y={scene.canvas.height / 2 - canvasMask.y - canvasMaskHeight / 2 + 1}
                        width={canvasMaskWidth - 2}
                        height={canvasMaskHeight - 2}
                        fill="none"
                        stroke="rgba(255, 255, 255, 0.7)"
                        strokeWidth="1"
                      />
                    )}
                  </svg>
                ) : null}
              </div>
            </div>
          </div>

          {demoLoading ? (
            <div className="canvas-empty" role="status" aria-live="polite">
              <div className="canvas-empty-card">
                <h3>{lang === 'zh' ? '正在加载示例…' : 'Loading example…'}</h3>
                <p>{demo && animationDemos[demo][lang === 'zh' ? 'zh' : 'en']}</p>
              </div>
            </div>
          ) : orderedElements.length === 0 ? (
            <div className="canvas-empty">
              <div
                className="canvas-empty-card"
                onMouseDown={(event) => {
                  // 空画布卡片不在舞台内，需自行接管中键/空格平移，否则事件无法冒泡到舞台
                  if (event.button === 1 || spaceRef.current) {
                    event.preventDefault();
                    stageRef.current?.focus({preventScroll:true});
                    beginPan(event.clientX, event.clientY);
                    return;
                  }
                  if (event.button === 0) event.stopPropagation();
                }}
                onClick={(event) => event.stopPropagation()}
                onDragOver={(event) => event.preventDefault()}
                onDrop={handleCanvasDrop}
              >
                <div className="empty-box-icon">
                  <Icon name="image" size={20} />
                </div>
                <h3>{t("canvas.empty.title")}</h3>
                <p>{t("canvas.empty.desc")}</p>
                <div className="canvas-quick-setup" title={t("canvas.empty.sizeTitle")}>
                  <span>{t("canvas.empty.size")}</span>
                  <input
                    type="number"
                    min="1"
                    max="2048"
                    value={Math.round(scene.canvas.width)}
                    onChange={(event) => updateCanvasSize("width", Number(event.target.value))}
                    aria-label={t("canvas.empty.widthAria")}
                  />
                  <em>×</em>
                  <input
                    type="number"
                    min="1"
                    max="2048"
                    value={Math.round(scene.canvas.height)}
                    onChange={(event) => updateCanvasSize("height", Number(event.target.value))}
                    aria-label={t("canvas.empty.heightAria")}
                  />
                  <em>px</em>
                </div>
                <div className="empty-box-actions">
                  <button className="btn btn-primary" onClick={() => openStartPanel("library")}>{t("layers.empty.browse")}</button>
                  <button className="btn btn-ghost" onClick={() => openStartPanel("import")}>{t("layers.empty.import")}</button>
                  <button className="btn btn-ghost" onClick={() => setHelpPage("welcome")} aria-haspopup="dialog">{t("help.start")}</button>
                </div>
                <button className="link-btn" onClick={loadSampleScene}>{t("canvas.empty.sample")}</button>
                <a className="link-btn" href={WEBMCP_GUIDE_URL} target="_blank" rel="noreferrer">{t("canvas.empty.ai")}</a>
              </div>
            </div>
          ) : null}

          <button
            className="canvas-meta-chip"
            title={t("canvas.metaTitle")}
            onClick={() => {
              setRightTab("props");
              setPropsView("canvas");
            }}
          >
            {Math.round(scene.canvas.width)} × {Math.round(scene.canvas.height)}
          </button>
          {clip && <div className="motion-transport" role="group" aria-label={lang==='zh'?'动画播放':'Animation playback'}>
            <button className="motion-play" disabled={!clip.duration}
              aria-label={playing ? (lang==='zh'?'暂停':'Pause') : (lang==='zh'?'播放':'Play')}
              title={playing ? (lang==='zh'?'暂停':'Pause') : (lang==='zh'?'播放':'Play')}
              onClick={()=>{setSpinePreview(true); if (!playing && time >= clip.duration) seek(0); setPlaying(!playing);}}>
              <Icon name={playing?'pause':'play'} size={16}/>
            </button>
            <div className="motion-timeline">
              <div className="motion-time-heading"><strong>{scene.spine?.animation}</strong><span><output aria-live="off">{time.toFixed(2)} s</output> / {clip.duration.toFixed(2)} s</span></div>
              <input aria-label="Spine time" type="range" min={0} max={clip.duration} step="any" value={time}
                style={{'--played': `${clip.duration ? 100*time/clip.duration : 0}%`} as React.CSSProperties}
                onChange={e=>{setSpinePreview(true); setPlaying(false); seek(Number(e.target.value)); }}/>
            </div>
            <button className="btn btn-ghost motion-setup" disabled={!spinePreview} onClick={()=>{setPlaying(false); setSpinePreview(false); seek(0);}}>{lang==='zh'?'静止姿态':'Setup pose'}</button>
          </div>}
        </section>

        <aside className="sidebar sidebar-right" data-tour="right-panel">
          <div className="sidebar-tabs">
            <div className="seg">
              <button className={rightTab === "props" ? "active" : ""} onClick={() => setRightTab("props")}>
                <Icon name="artboard" size={13} />
                <span>{t("tab.props")}</span>
              </button>
              <button className={rightTab === "code" ? "active" : ""} onClick={() => setRightTab("code")}>
                <Icon name="code" size={13} />
                <span>{t("tab.code")}</span>
              </button>
            </div>
          </div>

          {rightTab === "props" ? (
            <>
              <div className="props-switch">
                <div className="seg">
                  <button
                    disabled={!selectionIds.length}
                    className={selectionIds.length && propsView === "element" ? "active" : ""}
                    onClick={() => selectionIds.length && setPropsView("element")}
                    title={selectionIds.length ? t("props.elementTitle") : t("props.elementEmpty")}
                  >
                    {t("props.element")}
                  </button>
                  <button
                    className={!selectionIds.length || propsView === "canvas" ? "active" : ""}
                    onClick={() => setPropsView("canvas")}
                    title={t("props.canvasTitle")}
                  >
                    {t("props.canvas")}
                  </button>
                </div>
              </div>
              {selectedElement && propsView === "element" && !multiSelected ? (
                <div className="props-subtabs">
                  <div className="seg seg-compact" role="tablist" aria-label={t("props.element")}>
                    <button role="tab" aria-selected={elementTab === "basic"} className={elementTab === "basic" ? "active" : ""} onClick={() => setElementTab("basic")}>{t("props.basic")}</button>
                    <button role="tab" aria-selected={elementTab === "advanced"} className={elementTab === "advanced" ? "active" : ""} onClick={() => setElementTab("advanced")}>{t("props.advanced")}</button>
                  </div>
                </div>
              ) : null}
              <div className="panel-scroll stack">
              {selectedId && propsView==="element" ? <div className="selection-tools" role="group" aria-label={t('groups.actions')}>
                <strong>{multiSelected ? t('selection.count',{n:selectedElements.length}) : t('props.element')}</strong>
                <button className="layer-tool-button" aria-label={revealLabel} title={revealLabel} onClick={()=>revealLayers()}><LocateFixed size={15}/></button>
                <button className="layer-tool-button" aria-label={t(layerState.visible?'groups.hide':'groups.show')} title={t(layerState.visible?'groups.hide':'groups.show')} onClick={()=>setLayerFlag('visible')}>
                  {layerState.visible?<Eye size={15}/>:<EyeOff size={15}/>}
                </button>
                <button className="layer-tool-button" aria-label={t(layerState.locked?'groups.unlock':'groups.lock')} title={t(layerState.locked?'groups.unlock':'groups.lock')} onClick={()=>setLayerFlag('locked')}>
                  {layerState.locked?<Lock size={15}/>:<LockOpen size={15}/>}
                </button>
                <button className="layer-tool-button" aria-label={t('groups.actions')} title={t('groups.actions')} onClick={event=>{
                  event.stopPropagation();const rect=event.currentTarget.getBoundingClientRect();openLayerMenu(selectedId,rect.left,rect.bottom);
                }}><MoreHorizontal size={16}/></button>
              </div> : null}
              {multiSelected && propsView === "element" ? <>
                {selectedGroup?.kind==="group" && selectionIds.length===1 ? <>
                  <div className="group-inspector">
                    <input key={`${selectedGroup.id}:${selectedGroup.name}`} aria-label={t('groups.name')} defaultValue={selectedGroup.name}
                      onBlur={event=>{const name=event.target.value.trim()||selectedGroup.name;event.target.value=name;
                        if(name!==selectedGroup.name)layerAction(()=>patchLayer(sceneRef.current,selectedGroup.id,{name}));}}
                      onKeyDown={event=>{if(event.nativeEvent.isComposing)return;
                        if(event.key==='Escape')event.currentTarget.value=selectedGroup.name;
                        if(event.key==='Enter'||event.key==='Escape')event.currentTarget.blur();}}/>
                    <button className="layer-tool-button" onClick={()=>enterGroup(selectedGroup.id)} aria-label={t('groups.enter')} title={t('groups.enter')}><Scan size={16}/></button>
                    <button className="layer-tool-button" aria-pressed={aiScope===selectedGroup.id} title={aiScopeLabel} aria-label={aiScopeLabel}
                      onClick={()=>setAiScope(aiScope===selectedGroup.id?null:selectedGroup.id)}><Sparkles size={15}/></button>
                  </div>
                </> : null}
                <div className="selection-tools is-spread">
                  <button className="layer-tool-button" title={t('selection.copy')} aria-label={t('selection.copy')} onClick={copySelectionToClipboard}><Copy size={15}/></button>
                  <button className="layer-tool-button" title={t('selection.paste')} aria-label={t('selection.paste')} onClick={()=>pasteSelected()}><ClipboardPaste size={15}/></button>
                  <button className="layer-tool-button" title={t('selection.duplicate')} aria-label={t('selection.duplicate')} onClick={duplicateSelected}><CopyPlus size={15}/></button>
                  <button className="layer-tool-button" title={t('groups.group')} aria-label={t('groups.group')} disabled={!layerState.canGroup} onClick={groupSelected}><Group size={15}/></button>
                  <button className="layer-tool-button" title={t('groups.ungroup')} aria-label={t('groups.ungroup')} disabled={!layerState.canUngroup} onClick={ungroupSelected}><Ungroup size={15}/></button>
                  <button className="layer-tool-button destructive" title={t('selection.delete')} aria-label={t('selection.delete')} onClick={removeSelected}><Trash2 size={15}/></button>
                </div>
                <LayerAlignment scene={scene} ids={layerState.roots} onApply={next=>layerAction(()=>next)}/>
                {selectedBounds ? <>
                  <div className="section-head"><span>{t("selection.position")}</span></div>
                  <div className="grid-2">
                    <NumField label="X" value={Math.round(selectedBounds.x+selectedBounds.width/2)} onChange={x=>commitScene(current=>({...current,elements:translateSelection(current.elements,selectedLeafIds(current,selectionRef.current),x-(selectedBounds.x+selectedBounds.width/2),0,current.canvas)}))} />
                    <NumField label="Y" value={Math.round(selectedBounds.y+selectedBounds.height/2)} onChange={y=>commitScene(current=>({...current,elements:translateSelection(current.elements,selectedLeafIds(current,selectionRef.current),0,y-(selectedBounds.y+selectedBounds.height/2),current.canvas)}))} />
                  </div>
                </> : null}
                <div className="section-head"><span>{t("selection.layers")}</span></div>
                <div className="selection-tools is-spread">
                  {([['top',ArrowUpToLine],['up',ArrowUp],['down',ArrowDown],['bottom',ArrowDownToLine]] as const).map(([direction,Glyph])=><button className="layer-tool-button" title={t(`selection.${direction}`)} aria-label={t(`selection.${direction}`)} key={direction} onClick={()=>moveLayer(direction)}><Glyph size={15}/></button>)}
                </div>
                <button className="link-btn" onClick={()=>selectIds([])}>{t("selection.clear")}</button>
              </> : selectedElement && propsView === "element" ? (
                <>
                  <div className="inspector-head">
                    {selectedElement.type === "image" && selectedElement.imageAssetId ? (
                      <InspectorImagePreview assetId={selectedElement.imageAssetId} imageType={selectedElement.imageType}
                        stretchPreviewUrl={assetCatalog?.assets[selectedElement.imageAssetId]?.stretchPreviewUrl} />
                    ) : (
                      <ShapeGlyph type={selectedElement.type} color={selectedElement.color} assetId={selectedElement.imageAssetId} tint={selectedElement.imageTint} prefabId={selectedElement.prefabId}
                        imageType={selectedElement.imageType} width={selectedElement.width} height={selectedElement.height} />
                    )}
                    <div className="layer-info">
                      <strong>{getElementBaseName(selectedElement, shapeLabels)}</strong>
                      <span>{shapeLabels[selectedElement.type]} · {t("props.layer", { n: selectedElement.zIndex + 1 })}</span>
                    </div>
                  </div>

                  {elementTab === "advanced" ? (
                    selectedElement.type === "other" ? <div className="tip-box">{t("luaMask.unsupported")}</div> :
                    <LuaMaskInspector key={selectedElement.id} mask={selectedElement.luaMask}
                      supportsFill={selectedElement.type !== "textbox"}
                      width={selectedElement.width * Math.abs(selectedElement.type === "textbox" ? selectedElement.textBox?.scaleX ?? 1 : 1)}
                      height={selectedElement.height * Math.abs(selectedElement.type === "textbox" ? selectedElement.textBox?.scaleY ?? 1 : 1)}
                      showGuides={showMaskGuides} onShowGuides={setShowMaskGuides}
                      onPreview={previewMask} onChange={luaMask => updateSelected({ luaMask })} />
                  ) : <>
                  <div className="section-head"><span>{t("props.transform")}</span></div>
                  <div className="grid-2">
                    <NumField label="X" value={Math.round(selectedElement.x)} onChange={(value) => updateSelected({ x: value })} />
                    <NumField label="Y" value={Math.round(selectedElement.y)} onChange={(value) => updateSelected({ y: value })} />
                    <NumField label={t("props.width")} value={selectedElement.type === "image" ? Math.round(selectedElement.width * 100) / 100 : Math.round(selectedElement.width)} min={1} step={selectedElement.type === "image" ? 0.01 : undefined} onChange={(value) => updateSelected({ width: Math.max(1, value) })} />
                    <NumField label={t("props.height")} value={selectedElement.type === "image" ? Math.round(selectedElement.height * 100) / 100 : Math.round(selectedElement.height)} min={1} step={selectedElement.type === "image" ? 0.01 : undefined} onChange={(value) => updateSelected({ height: Math.max(1, value) })} />
                  </div>
                  <div className="field">
                    <span>{t("props.rotation")} Z</span>
                    <div className="row">
                      <input
                        type="number"
                        min="-180"
                        max="180"
                        step="0.1"
                        value={selectedElement.rotation}
                        onChange={(event) => updateSelected({ rotation: Number(event.target.value) })}
                      />
                      <button className="icon-btn" onClick={() => updateSelected({ rotation: 0, rotationX: 0, rotationY: 0 })} title={t("props.rotationReset")}>
                        <Icon name="rotateCw" size={13} />
                      </button>
                    </div>
                  </div>

                  <div className="grid-2">
                    <NumField label={`${t("props.rotation")} X`} value={selectedElement.rotationX ?? 0} step={0.1} onChange={(value) => updateSelected({ rotationX: value })} />
                    <NumField label={`${t("props.rotation")} Y`} value={selectedElement.rotationY ?? 0} step={0.1} onChange={(value) => updateSelected({ rotationY: value })} />
                  </div>

                  {selectedElement.type === "textbox" ? (
                    <TextBoxInspector
                      element={selectedElement}
                      onChange={(patch) => updateSelected(patch)}
                    />
                  ) : (
                    <>
                  <div className="section-head"><span>{t("props.appearance")}</span></div>
                  {selectedElement.type === "image" ? (
                    <>
                    <div className="field">
                      <span>{t("props.assetId")}</span>
                      <div className="asset-id-row">
                        <code>{selectedElement.imageAssetId ?? "—"}</code>
                        <em>{t("props.assetTintable")}</em>
                      </div>
                    </div>
                    <ImageTypeSelect value={selectedElement.imageType} metadata={selectedElement.imageAssetId ? readMetaCache(selectedElement.imageAssetId) : null}
                      onChange={imageType => updateSelected({ imageType: imageType ?? "basic" })} />
                    </>
                  ) : null}
                  {selectedElement.type === "prefab" ? (
                    <>
                      <div className="field"><span>{t("prefab.id")}</span><code>{selectedElement.prefabId}</code></div>
                      <label className="field" htmlFor="prefab-variable">
                        <span>{t("prefab.variable")}</span>
                        <input id="prefab-variable" value={selectedElement.prefabVariable ?? ""} maxLength={128} spellCheck={false}
                          aria-invalid={!validPrefabVariable(selectedElement.prefabVariable ?? "")}
                          onChange={(event) => updateSelected({ prefabVariable: event.target.value })} />
                      </label>
                      <div className="tip-box">{t("prefab.variableHint")}</div>
                    </>
                  ) : null}
                  <div className="field">
                    <span>{selectedElement.type === "image" || selectedElement.type === "prefab" ? t("props.tintColor") : t("props.fillColor")}</span>
                    <ColorField value={selectedElement.type === "image" && !selectedElement.imageTint ? "#ffffff" : selectedElement.color} onChange={(color) => updateSelected({ color, ...(selectedElement.type === "image" ? { imageTint: true } : {}) })} />
                  </div>
                  <div className="field">
                    <span>{t("props.opacity")}</span>
                    <div className="row">
                      <input
                        type="range"
                        min="0"
                        max="1"
                        step="0.01"
                        value={selectedElement.opacity}
                        onChange={(event) => updateSelected({ opacity: Number(event.target.value) })}
                      />
                      <input
                        className="pct-input"
                        type="number"
                        min="0"
                        max="100"
                        value={Math.round(selectedElement.opacity * 100)}
                        onChange={(event) => updateSelected({ opacity: clamp(Number(event.target.value) / 100, 0, 1) })}
                      />
                    </div>
                  </div>
                    </>
                  )}

                  <div className="section-head"><span>{t("props.layerSection")}</span></div>
                  <div className="layer-controls">
                    <input
                      type="number"
                      min="1"
                      max={Math.max(1, orderedElements.length)}
                      value={selectedElement.zIndex + 1}
                      onChange={(event) => moveLayerToPosition(Number(event.target.value) || 1)}
                      title={t("props.layerNumberTitle")}
                    />
                    <div className="icon-row">
                      <button className="icon-btn" onClick={() => moveLayer("top")} title={t("props.layerTop")}>
                        <Icon name="arrowTop" size={13} />
                      </button>
                      <button className="icon-btn" onClick={() => moveLayer("up")} title={t("props.layerUp")}>
                        <Icon name="arrowUp" size={13} />
                      </button>
                      <button className="icon-btn" onClick={() => moveLayer("down")} title={t("props.layerDown")}>
                        <Icon name="arrowDown" size={13} />
                      </button>
                      <button className="icon-btn" onClick={() => moveLayer("bottom")} title={t("props.layerBottom")}>
                        <Icon name="arrowBottom" size={13} />
                      </button>
                    </div>
                  </div>
                  {selectedElement.type !== "prefab" ? (
                  <label className="check-row" title={t("props.bgTitle")}>
                    <input
                      type="checkbox"
                      checked={selectedElement.isBackground}
                      onChange={(event) => updateSelected({ isBackground: event.target.checked })}
                    />
                    <span>
                      {t("props.bgLabel")}
                      <em>{t("props.bgHint")}</em>
                    </span>
                  </label>
                  ) : null}

                  </>}
                  <div className="section-spacer" />
                  <button className="btn btn-danger-ghost btn-block" onClick={removeSelected}>
                    <Icon name="trash" size={13} />
                    <span>{t("props.delete")}</span>
                  </button>
                </>
              ) : (
                <>
                  <div className="section-head"><span>{t("props.canvasSettings")}</span></div>
                  <div className="grid-2">
                    <NumField label={t("props.widthW")} value={Math.round(scene.canvas.width)} min={1} max={2048} onChange={(value) => updateCanvasSize("width", value)} />
                    <NumField label={t("props.heightH")} value={Math.round(scene.canvas.height)} min={1} max={2048} onChange={(value) => updateCanvasSize("height", value)} />
                  </div>
                  <label className="check-row" title={t("props.lockAspectTitle")}>
                    <input type="checkbox" checked={lockAspectRatio} onChange={(event) => setLockAspectRatio(event.target.checked)} />
                    <span>{t("props.lockAspect")}</span>
                  </label>
                  <div className="field" title={t("props.sceneScaleTitle")}>
                    <span>{t("props.sceneScale")}</span>
                    <div className="row">
                      <input
                        type="number"
                        min="0.1"
                        max="4"
                        step="0.1"
                        value={sceneScaleInput}
                        onChange={(event) => setSceneScaleInput(event.target.value)}
                        aria-label={t("props.sceneScale")}
                      />
                      <button className="btn btn-ghost" onClick={() => scaleScene(Number(sceneScaleInput))}>
                        {t("props.sceneScaleApply")}
                      </button>
                    </div>
                    <div className="scale-preset-row">
                      <button className="btn btn-ghost" onClick={() => applySceneScalePreset(0.5)}>0.5×</button>
                      <button className="btn btn-ghost" onClick={() => applySceneScalePreset(1.5)}>1.5×</button>
                      <button className="btn btn-ghost" onClick={() => applySceneScalePreset(2)}>2×</button>
                    </div>
                  </div>
                  <div className="field">
                    <span>{t("props.viewBg")}</span>
                    <div className="view-bg-row">
                      {([
                        { color: DEFAULT_VIEW_BG_COLOR, label: t("props.viewBgDefault") },
                        { color: "#e5e7eb", label: t("props.viewBgLight") },
                        { color: "#ffffff", label: t("props.viewBgWhite") },
                        { color: "#000000", label: t("props.viewBgBlack") }
                      ] as const).map((preset) => (
                        <button
                          key={preset.color}
                          className="view-bg-swatch"
                          style={{ background: preset.color }}
                          title={preset.label}
                          aria-label={preset.label}
                          onClick={() => updateViewBackground({ kind: "color", color: preset.color })}
                        />
                      ))}
                      <button
                        className="view-bg-swatch view-bg-checker"
                        title={t("props.viewBgChecker")}
                        aria-label={t("props.viewBgChecker")}
                        onClick={() => updateViewBackground({ kind: "checker" })}
                      />
                      <button
                        className="view-bg-swatch"
                        style={viewBackgroundCss({ kind: "image", src: DEFAULT_BACKDROP_URL }, 1)}
                        title={t("props.viewBgPresetImage")}
                        aria-label={t("props.viewBgPresetImage")}
                        onClick={() => updateViewBackground({ kind: "image", src: DEFAULT_BACKDROP_URL })}
                      />
                    </div>
                    <div className="row">
                      <ColorField
                        value={viewBackground.kind === "color" ? viewBackground.color : DEFAULT_VIEW_BG_COLOR}
                        onChange={(color) => updateViewBackground({ kind: "color", color })}
                      />
                      <button
                        className="btn btn-ghost"
                        onClick={() => viewBgFileRef.current?.click()}
                        title={t("props.viewBgImageHint")}
                      >
                        {t("props.viewBgImage")}
                      </button>
                      <input
                        ref={viewBgFileRef}
                        type="file"
                        accept="image/*"
                        hidden
                        onChange={handleViewBackgroundFile}
                      />
                    </div>
                    <p className="field-hint">{t("props.viewBgHint")}</p>
                  </div>

                  <div className="section-head"><span>{t("props.maskSettings")}</span></div>
                  <label className="check-row" title={t("props.maskEnabledTitle")}>
                    <input
                      type="checkbox"
                      checked={canvasMask.enabled}
                      onChange={(event) => updateCanvasMask({ enabled: event.target.checked })}
                    />
                    <span>{t("props.maskEnabled")}</span>
                  </label>
                  <div className="field">
                    <span>{t("props.maskShape")}</span>
                    <div className="seg seg-compact">
                      <button
                        className={canvasMask.shapeType === 1 ? "active" : ""}
                        onClick={() => updateCanvasMask({ shapeType: 1 })}
                      >
                        {t("props.maskShapeRect")}
                      </button>
                      <button
                        className={canvasMask.shapeType === 2 ? "active" : ""}
                        onClick={() => updateCanvasMask({ shapeType: 2 })}
                      >
                        {t("props.maskShapeCircle")}
                      </button>
                    </div>
                  </div>
                  <div className="grid-2">
                    <NumField
                      label={t("props.maskOffsetX")}
                      value={Math.round(canvasMask.x)}
                      min={-4096}
                      max={4096}
                      onChange={(value) => updateCanvasMask({ x: value })}
                    />
                    <NumField
                      label={t("props.maskOffsetY")}
                      value={Math.round(canvasMask.y)}
                      min={-4096}
                      max={4096}
                      onChange={(value) => updateCanvasMask({ y: value })}
                    />
                  </div>
                  <label className="check-row" title={t("props.maskFollowTitle")}>
                    <input
                      type="checkbox"
                      checked={canvasMask.width === null && canvasMask.height === null}
                      onChange={(event) =>
                        updateCanvasMask(
                          event.target.checked
                            ? { width: null, height: null }
                            : { width: Math.round(scene.canvas.width), height: Math.round(scene.canvas.height) }
                        )
                      }
                    />
                    <span>{t("props.maskFollow")}</span>
                  </label>
                  <div className="grid-2">
                    <NumField
                      label={t("props.widthW")}
                      value={Math.round(canvasMaskWidth)}
                      min={1}
                      max={4096}
                      onChange={(value) => updateCanvasMask({ width: Math.max(1, value) })}
                    />
                    <NumField
                      label={t("props.heightH")}
                      value={Math.round(canvasMaskHeight)}
                      min={1}
                      max={4096}
                      onChange={(value) => updateCanvasMask({ height: Math.max(1, value) })}
                    />
                  </div>
                  <label className="check-row" title={t("props.maskPreviewTitle")}>
                    <input
                      type="checkbox"
                      checked={canvasMask.previewOnCanvas}
                      onChange={(event) => updateCanvasMask({ previewOnCanvas: event.target.checked })}
                    />
                    <span>{t("props.maskPreview")}</span>
                  </label>

                  <div className="section-head"><span>{t("props.stats")}</span></div>
                  <div className="stat-row">
                    <span>{t("props.elementCount")}</span>
                    <strong>{orderedElements.length}</strong>
                  </div>
                  <div className="stat-row">
                    <span>{t("props.canvasSize")}</span>
                    <strong>{Math.round(scene.canvas.width)} × {Math.round(scene.canvas.height)}</strong>
                  </div>

                  <div className="tip-box">{t("props.canvasTip")}</div>
                </>
              )}
              </div>
            </>
          ) : (
            <>
              <div className="code-panel">
                <div className="seg seg-compact">
                  {(["json", "css", "svg", "lua"] as PreviewTab[]).map((tab) => (
                    <button
                      key={tab}
                      className={previewTab === tab ? "active" : ""}
                      disabled={luaOnly && tab !== "json" && tab !== "lua"}
                      onClick={() => setPreviewTab(tab)}
                    >
                      {previewLabels[tab]}
                    </button>
                  ))}
                </div>
                {previewTab === "lua" ? (
                  <div className="tip-box">{t("export.lua.setup")}</div>
                ) : null}
                {previewTab === "lua" && scene.elements.some(element => element.type !== "textbox" && fillActive(element.luaMask)) ? (
                  <div className="message-box warning">{t("export.lua.fillTemplate")}</div>
                ) : null}
                {luaOnly ? <div className="tip-box">{luaOnlyHint}</div> : null}
                {previewTab === "lua" && scene.elements.some((element) => element.type === "other") ? (
                  <div className="message-box warning">{t("export.lua.preservedOnly")}</div>
                ) : null}
                {previewTab === "svg" && svgExportWarning ? (
                  <div className="message-box warning" data-tour="svg-ring-warning">
                    <p>{svgExportWarning}</p>
                  </div>
                ) : null}
                <textarea
                  readOnly
                  spellCheck={false}
                  value={previewTab === "json" ? generatedJson : previewTab === "css" ? generatedCss : previewTab === "lua" ? generatedLua : generatedSvg}
                />
              </div>
              <div className="sidebar-footer sidebar-footer-row">
                <button className="btn btn-ghost" onClick={() => {
                  delete previewCacheRef.current[previewTab];
                  setPreviewRevision((value) => value + 1);
                }} title={t("code.refreshTitle")}>
                  <Icon name="rotateCw" size={13} />
                  <span>{t("code.refresh")}</span>
                </button>
                <button className="btn btn-primary" onClick={copyCurrentCode}>
                  <Icon name="copy" size={13} />
                  <span>{t("code.copy", { label: previewLabels[previewTab] })}</span>
                </button>
              </div>
            </>
          )}
        </aside>
      </main>

      <footer className="statusbar">
        <div className="status-left">
          <Icon name="info" size={12} />
          <span>{status}</span>
        </div>
        <div className="status-right">
          <span>{t("statusbar.elements")} {orderedElements.length}</span>
          {selectionIds.length ? <span>{t('selection.layersCount',{n:layerState.roots.length})}</span> : null}
          <i />
          <span>{Math.round(scene.canvas.width)} × {Math.round(scene.canvas.height)}</span>
          <i />
          <span>{t("statusbar.qq")}</span>
        </div>
      </footer>

      {pendingUngroup && <LayerDialog title={lang==='zh'?'解组并移除动画绑定？':'Ungroup and remove animation bindings?'} onClose={()=>setPendingUngroup(null)}>
        <p>{lang==='zh'?'以下组的图元将保留，组上的动画绑定将被移除。':'The elements will remain, but these groups will lose their animation bindings.'}</p>
        <strong>{pendingUngroup.names.join(' · ')}</strong>
        <footer><button className="btn btn-ghost" onClick={()=>setPendingUngroup(null)}>{t('luaMask.cancel')}</button>
        <button className="btn btn-primary" onClick={()=>applyUngroup(pendingUngroup.scene,pendingUngroup.ids)}>{t('groups.ungroup')}</button></footer>
      </LayerDialog>}
      {quickEdit && layersIndex.has(quickEdit.targetId) && layerState.roots.length>0 ? (
        <LayerMenu at={quickEdit} index={layersIndex} selection={layerState} aiScope={aiScope} canPaste={!!clipboardRef.current.layers.length}
          close={closeLayerMenu} hover={setHoveredRow} pick={setSelectedId} reveal={()=>revealLayers()} rename={renameLayer}
          copy={copySelectionToClipboard} paste={()=>pasteSelected(true)} duplicate={duplicateSelected} remove={removeSelected}
          group={groupSelected} ungroup={ungroupSelected} toggle={setLayerFlag} reorder={moveLayer}
          enter={()=>enterGroup(focusGroup)} scope={()=>setAiScope(aiScope===focusGroup?null:focusGroup)}
          move={parent=>layerAction(()=>moveLayers(sceneRef.current,layerState.roots,parent),layerState.roots)}>
          {quickEditElement && !multiSelected ? <>
          <div className="section-head">
            <span>{t("quick.edit")}</span>
            <em>{shapeLabels[quickEditElement.type]}</em>
          </div>
          <div className="field">
            <span>{t("props.fillColor")}</span>
            <ColorField value={quickEditElement.color} onChange={(color) => updateQuickEdit({ color })} />
          </div>
          <div className="field">
            <span>{t("props.opacity")} {Math.round(quickEditElement.opacity * 100)}%</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={quickEditElement.opacity}
              onChange={(event) => updateQuickEdit({ opacity: Number(event.target.value) })}
            />
          </div>
          <div className="quick-scale-actions">
            <button className="btn btn-ghost" onClick={() => scaleQuickEdit(0.9)}>{t("quick.shrink")}</button>
            <button className="btn btn-ghost" onClick={() => scaleQuickEdit(1.1)}>{t("quick.grow")}</button>
          </div>
          </> : null}
        </LayerMenu>
      ) : null}
      {luaDialogOpen ? <LuaScriptDialog scene={scene} returnFocusTo={exportButtonRef.current} onClose={() => setLuaDialogOpen(false)} /> : null}
      {helpPage && (
        <HelpDialog
          page={helpPage}
          setPage={setHelpPage}
          isMac={isMac}
          onClose={closeHelp}
          onStart={(tab) => {
            closeHelp();
            openStartPanel(tab);
          }}
        />
      )}
    </div>
  );
}

function LuaScriptDialog({ scene, returnFocusTo, onClose }: { scene: SceneDocument; returnFocusTo: HTMLElement | null; onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const codeRef = useRef<HTMLTextAreaElement>(null);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ scene: SceneDocument; phase: "loading" | "ready" | "error"; text: string; error: string }>(
    { scene, phase: "loading", text: "", error: "" }
  );
  const [copying, setCopying] = useState(false);
  const [copyResult, setCopyResult] = useState<{ text: string; ok: boolean } | null>(null);
  const current = result.scene === scene ? result : { phase: "loading", text: "", error: "" };
  const ready = current.phase === "ready";

  useEffect(() => {
    const dialog = dialogRef.current;
    const previousFocus = returnFocusTo ?? document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [returnFocusTo]);

  useEffect(() => {
    const controller = new AbortController();
    setResult({ scene, phase: "loading", text: "", error: "" });
    setCopyResult(null);
    void fetchTextExport("/api/export/lua", scene, controller.signal).then((text) => {
      if (!controller.signal.aborted) setResult({ scene, phase: "ready", text, error: "" });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ scene, phase: "error", text: "", error: error instanceof Error ? error.message : String(error) });
    });
    return () => controller.abort();
  }, [scene, revision]);

  async function copyScript() {
    if (!ready || copying) return;
    const text = current.text;
    setCopying(true);
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // Keep fallback selection inside the modal; elements behind it are inert.
      codeRef.current?.focus();
      codeRef.current?.select();
      try { ok = document.execCommand("copy"); } catch { /* Leave the script selected for manual copying. */ }
    }
    setCopyResult({ text, ok });
    setCopying(false);
  }

  return <dialog ref={dialogRef} className="lua-script-dialog" aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => {
      if (event.target !== event.currentTarget) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
    }}>
    <div className="lua-script-heading">
      <h2 id={titleId}>{t("luaDialog.title")}</h2>
      <button className="icon-btn" type="button" onClick={onClose} aria-label={t("luaDialog.close")} title={t("luaDialog.close")}><Icon name="x" size={18} /></button>
    </div>
    <p className="lua-script-hint">{t("luaDialog.hint")}</p>
    {scene.elements.some((element) => element.type === "other") ? <div className="message-box warning">{t("export.lua.preservedOnly")}</div> : null}
    <div className={`lua-script-status${current.phase === "error" ? " is-error" : ""}`} role="status" aria-live="polite">
      {current.phase === "loading" ? t("luaDialog.loading") : current.phase === "error" ? t("statusbar.exportFailed", { msg: current.error }) : ""}
    </div>
    <textarea ref={codeRef} readOnly spellCheck={false} wrap="off" value={current.text}
      aria-label={t("luaDialog.code")} aria-busy={current.phase === "loading"} />
    <div className="lua-script-footer">
      <button className="btn btn-ghost" type="button" disabled={current.phase === "loading"} onClick={() => setRevision((value) => value + 1)}>
        <Icon name="rotateCw" size={13} /><span>{t("code.refresh")}</span>
      </button>
      <span className="lua-script-copy-status" role="status" aria-live="polite">
        {copyResult?.text === current.text ? t(copyResult.ok ? "statusbar.copied" : "statusbar.copyFailed", { label: "Lua" }) : ""}
      </span>
      <button className="btn btn-primary" type="button" disabled={!ready || copying} onClick={() => void copyScript()}>
        <Icon name="copy" size={13} /><span>{t("code.copy", { label: "Lua" })}</span>
      </button>
    </div>
  </dialog>;
}

function HelpDialog({ page, setPage, isMac, onClose, onStart }: {
  page: HelpPage;
  setPage: (page: HelpPage) => void;
  isMac: boolean;
  onClose: () => void;
  onStart: (tab: "library" | "import") => void;
}) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const docs = new URL(".", WEBMCP_GUIDE_URL).href;
  const welcome = page === "welcome";
  const closeLabel = t(welcome ? "welcome.close" : "help.close");

  useEffect(() => {
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement;
    dialog?.showModal();
    dialog?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    return () => {
      dialog?.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className={welcome ? "welcome-dialog welcome-tour" : "welcome-dialog"}
      aria-labelledby={welcome ? "welcome-title" : undefined}
      aria-label={welcome ? undefined : t("topbar.help")}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
        }
      }}
    >
      <div className="welcome-head">
        {welcome ? <span className="welcome-mark"><Icon name="sparkle" size={24} /></span> : (
          <div className="seg" role="tablist" aria-label={t("topbar.help")}>
            {(["start", "shortcuts"] as const).map(tab => (
              <button key={tab} id={`help-${tab}`} role="tab" aria-controls="help-panel"
                aria-selected={page === tab} tabIndex={page === tab ? 0 : -1} className={page === tab ? "active" : ""}
                onClick={() => setPage(tab)} onKeyDown={event => {
                  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  const next = event.key === "Home" ? "start" : event.key === "End" ? "shortcuts" : tab === "start" ? "shortcuts" : "start";
                  setPage(next);
                  dialogRef.current?.querySelector<HTMLButtonElement>(`#help-${next}`)?.focus();
                }}>
                {t(tab === "start" ? "help.start" : "selection.shortcuts")}
              </button>
            ))}
          </div>
        )}
        <button className="icon-btn" onClick={onClose} aria-label={closeLabel} title={closeLabel}><Icon name="x" size={18} /></button>
      </div>
      {welcome ? <>
        <div className="welcome-body" tabIndex={0}>
          <h2 id="welcome-title">{t("welcome.title")}</h2>
          <p className="welcome-subtitle">{t("welcome.subtitle")}</p>
          <ol className="welcome-steps">
            {["create", "edit", "export", "ai"].map((step, index) => (
              <li key={step}>
                <span aria-hidden="true">{index + 1}</span>
                <div><strong>{t(`welcome.${step}`)}</strong><p>{t(`welcome.${step}Hint`)}</p></div>
              </li>
            ))}
          </ol>
          <div className="welcome-footer">
            <a href={`${docs}README.md`} target="_blank" rel="noreferrer">{t("help.docs")} ↗</a>
            <a href={WEBMCP_GUIDE_URL} target="_blank" rel="noreferrer">{t("help.ai")} ↗</a>
          </div>
        </div>
        <div className="welcome-actions">
          <button className="btn btn-ghost" onClick={() => onStart("import")}>{t("help.import")}</button>
          <button className="btn btn-primary" onClick={() => onStart("library")}>{t("welcome.start")}<Icon name="plus" size={15} /></button>
        </div>
      </> : (
        <div key={page} id="help-panel" role="tabpanel" aria-labelledby={`help-${page}`} tabIndex={page === "shortcuts" ? 0 : -1}>
          {page === "shortcuts" ? <ShortcutHelp isMac={isMac} /> : <>
            <h2>{t("brand.name")}</h2>
            <div className="welcome-actions">
              <button className="btn btn-primary" onClick={() => onStart("library")}><Icon name="layoutGrid" size={15} />{t("layers.empty.browse")}</button>
              <button className="btn btn-ghost" onClick={() => onStart("import")}><Icon name="upload" size={15} />{t("help.import")}</button>
            </div>
            <nav className="welcome-links">
              <a href={WEBMCP_GUIDE_URL} target="_blank" rel="noreferrer"><Icon name="sparkle" />{t("help.ai")}</a>
              <a href={`${docs}editor-interaction.md`} target="_blank" rel="noreferrer"><Icon name="layers" />{t("help.layers")}</a>
              <a href={`${docs}README.md#导入与导出`} target="_blank" rel="noreferrer"><Icon name="download" />{t("help.export")}</a>
              <a href={`${docs}README.md`} target="_blank" rel="noreferrer"><Icon name="book" />{t("help.docs")}</a>
            </nav>
          </>}
        </div>
      )}
    </dialog>
  );
}

function scaleRichTextSizes(text: string, factor: number): string {
  if (!text || !text.includes("<size")) {
    return text;
  }
  return text.replace(/<size\s*=\s*([0-9]+(?:\.[0-9]+)?)\s*>/gi, (_match, value: string) => {
    const scaled = Number.parseFloat(value) * factor;
    return `<size=${Math.max(1, Math.round(scaled * 100) / 100)}>`;
  });
}

function TextBoxPreview({ element }: { element: SceneElement }) {
  const box = textBoxOf(element);
  const justify = box.alignH === "left" ? "flex-start" : box.alignH === "right" ? "flex-end" : "center";
  const align = box.alignV === "top" ? "flex-start" : box.alignV === "bottom" ? "flex-end" : "center";
  const spans = parseRichText(box.text || " ");
  return (
    <div
      className="textbox-preview"
      style={{
        background: hexWithAlpha(box.bgColor, box.bgOpacity),
        color: hexWithAlpha(box.textColor, box.textOpacity),
        fontSize: box.fontSize,
        justifyContent: justify,
        alignItems: align,
        textAlign: box.alignH,
        WebkitTextStroke: box.outlineEnabled ? `1px ${hexWithAlpha(box.outlineColor, box.outlineOpacity)}` : "0",
        transform: `scale(${box.scaleX}, ${box.scaleY})`
      }}
    >
      <span>
        {spans.map((span, index) => (
          <span
            key={index}
            style={{
              color: span.color,
              fontStyle: span.italic ? "italic" : undefined,
              fontSize: span.size
            }}
          >
            {span.text}
          </span>
        ))}
      </span>
    </div>
  );
}

function TextBoxInspector({
  element,
  onChange
}: {
  element: SceneElement;
  onChange: (patch: Partial<SceneElement>) => void;
}) {
  const { t } = useI18n();
  const box = textBoxOf(element);

  function updateBox(patch: Partial<TextBoxSettings>) {
    const next = { ...box, ...patch };
    onChange({
      textBox: next,
      color: next.textColor,
      opacity: next.textOpacity
    });
  }

  return (
    <>
      <div className="section-head"><span>{t("props.visibility")}</span></div>
      <label className="check-row">
        <input type="checkbox" checked={box.visible} onChange={(event) => updateBox({ visible: event.target.checked })} />
        <span>{t("props.initialVisible")}</span>
      </label>

      <div className="section-head"><span>{t("props.textbox")}</span></div>
      <div className="grid-2">
        <NumField label={t("props.fontSize")} value={box.fontSize} min={1} max={256} onChange={(value) => updateBox({ fontSize: Math.max(1, value) })} />
        <NumField label={t("props.minFontSize")} value={box.minFontSize} min={1} max={256} onChange={(value) => updateBox({ minFontSize: Math.max(1, value) })} />
      </div>
      <label className="check-row">
        <input type="checkbox" checked={box.autoSize} onChange={(event) => updateBox({ autoSize: event.target.checked })} />
        <span>{t("props.autoSize")}</span>
      </label>
      <div className="field">
        <span>{t("props.textColor")}</span>
        <ColorOpacityField
          color={box.textColor}
          opacity={box.textOpacity}
          onColorChange={(textColor) => updateBox({ textColor })}
          onOpacityChange={(textOpacity) => updateBox({ textOpacity })}
        />
      </div>
      <div className="field">
        <span>{t("props.textboxBg")}</span>
        <ColorOpacityField
          color={box.bgColor}
          opacity={box.bgOpacity}
          onColorChange={(bgColor) => updateBox({ bgColor })}
          onOpacityChange={(bgOpacity) => updateBox({ bgOpacity })}
        />
      </div>
      <label className="check-row">
        <input type="checkbox" checked={box.outlineEnabled} onChange={(event) => updateBox({ outlineEnabled: event.target.checked })} />
        <span>{t("props.outlineEnabled")}</span>
      </label>
      <div className="field">
        <span>{t("props.outlineColor")}</span>
        <ColorOpacityField
          color={box.outlineColor}
          opacity={box.outlineOpacity}
          onColorChange={(outlineColor) => updateBox({ outlineColor })}
          onOpacityChange={(outlineOpacity) => updateBox({ outlineOpacity })}
        />
      </div>
      <div className="field">
        <span>{t("props.alignH")}</span>
        <div className="seg seg-compact">
          {(["left", "center", "right"] as AlignH[]).map((value) => (
            <button key={value} className={box.alignH === value ? "active" : ""} onClick={() => updateBox({ alignH: value })}>
              {t(`props.align.${value}`)}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span>{t("props.alignV")}</span>
        <div className="seg seg-compact">
          {(["top", "middle", "bottom"] as AlignV[]).map((value) => (
            <button key={value} className={box.alignV === value ? "active" : ""} onClick={() => updateBox({ alignV: value })}>
              {t(`props.align.${value}`)}
            </button>
          ))}
        </div>
      </div>
      <div className="grid-2">
        <NumField label={t("props.scaleX")} value={Number(box.scaleX.toFixed(2))} step={0.01} min={0.01} max={8} onChange={(value) => updateBox({ scaleX: Math.max(0.01, value) })} />
        <NumField label={t("props.scaleY")} value={Number(box.scaleY.toFixed(2))} step={0.01} min={0.01} max={8} onChange={(value) => updateBox({ scaleY: Math.max(0.01, value) })} />
      </div>
      <div className="section-head"><span>{t("props.anchor")}</span></div>
      <div className="field">
        <span>Min</span>
        <div className="grid-2">
          <NumField label="X" value={Number(box.anchorMinX.toFixed(2))} step={0.01} min={0} max={1} onChange={(value) => updateBox({ anchorType: "custom", anchorMinX: clamp(value, 0, 1) })} />
          <NumField label="Y" value={Number(box.anchorMinY.toFixed(2))} step={0.01} min={0} max={1} onChange={(value) => updateBox({ anchorType: "custom", anchorMinY: clamp(value, 0, 1) })} />
        </div>
      </div>
      <div className="field">
        <span>Max</span>
        <div className="grid-2">
          <NumField label="X" value={Number(box.anchorMaxX.toFixed(2))} step={0.01} min={0} max={1} onChange={(value) => updateBox({ anchorType: "custom", anchorMaxX: clamp(value, 0, 1) })} />
          <NumField label="Y" value={Number(box.anchorMaxY.toFixed(2))} step={0.01} min={0} max={1} onChange={(value) => updateBox({ anchorType: "custom", anchorMaxY: clamp(value, 0, 1) })} />
        </div>
      </div>
      <div className="field">
        <span>{t("props.anchorPivot")}</span>
        <div className="grid-2">
          <NumField label="X" value={Number(box.pivotX.toFixed(2))} step={0.01} min={0} max={1} onChange={(value) => updateBox({ pivotX: clamp(value, 0, 1) })} />
          <NumField label="Y" value={Number(box.pivotY.toFixed(2))} step={0.01} min={0} max={1} onChange={(value) => updateBox({ pivotY: clamp(value, 0, 1) })} />
        </div>
      </div>
      <div className="field">
        <span>{t("props.textContent")}</span>
        <textarea
          className="textbox-input"
          rows={4}
          value={box.text}
          onChange={(event) => updateBox({ text: event.target.value })}
        />
        <em className="field-hint">{t("props.richHint")}</em>
      </div>
    </>
  );
}

function ColorOpacityField({
  color,
  opacity,
  onColorChange,
  onOpacityChange
}: {
  color: string;
  opacity: number;
  onColorChange: (color: string) => void;
  onOpacityChange: (opacity: number) => void;
}) {
  return (
    <div className="color-opacity-field">
      <ColorField value={color} onChange={onColorChange} />
      <input
        className="pct-input"
        type="number"
        min="0"
        max="100"
        value={Math.round(opacity * 100)}
        onChange={(event) => onOpacityChange(clamp(Number(event.target.value) / 100, 0, 1))}
      />
      <span className="pct-suffix">%</span>
    </div>
  );
}

function NumField({
  label,
  value,
  onChange,
  min,
  max,
  step
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <label className="num-field">
      <span>{label}</span>
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

function ColorField({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const { t } = useI18n();
  const [text, setText] = useState(() => formatColorCode(value));

  useEffect(() => {
    setText(formatColorCode(value));
  }, [value]);

  function commit(raw: string) {
    const hex = raw.trim().replace(/^#/, "");
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      onChange(`#${hex.toLowerCase()}`);
    } else {
      setText(formatColorCode(value));
    }
  }

  return (
    <div className="color-field">
      <label className="swatch" style={{ background: toColorInput(value) }} title={t("color.pick")}>
        <input type="color" value={toColorInput(value)} onChange={(event) => onChange(event.target.value)} />
      </label>
      <div className="hex-wrap">
        <span>#</span>
        <input
          value={text}
          maxLength={6}
          spellCheck={false}
          onChange={(event) => setText(event.target.value.toUpperCase())}
          onBlur={(event) => commit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              (event.target as HTMLInputElement).blur();
            }
          }}
        />
      </div>
    </div>
  );
}

function buildSampleScene(shapeLabels: Record<ShapeType, string>, sourceName: string): SceneDocument {
  const base = EMPTY_SCENE();
  const make = (
    type: ShapeType,
    x: number,
    y: number,
    width: number,
    height: number,
    color: string,
    rotation = 0,
    opacity = 0.95
  ): SceneElement => ({
    id: crypto.randomUUID().slice(0, 8),
    name: shapeLabels[type],
    type,
    x,
    y,
    width,
    height,
    rotation: normalizeRotation(rotation),
    color,
    opacity,
    zIndex: 0,
    isBackground: false
  });

  const elements = [
    make("ellipse", 150, 150, 176, 176, "#0f766e"),
    make("five_point_star", 150, 140, 108, 108, "#fbbf24"),
    make("rectangle", 150, 226, 124, 26, "#115e59"),
    make("triangle", 82, 62, 46, 42, "#7c3aed", -18),
    make("four_point_star", 226, 70, 42, 42, "#38bdf8", 15)
  ].map((element, index) => ({ ...element, zIndex: index }));

  return {
    ...base,
    canvas: { width: 300, height: 300, background: TRANSPARENT_BACKGROUND, mask: { ...DEFAULT_CANVAS_MASK } },
    elements,
    meta: { sourceType: "editor", sourceName, warnings: [] }
  };
}

function ensureSceneLibrary(scene: SceneDocument): SceneDocument {
  const categories = scene.library?.categories?.length ? scene.library.categories : libraryCategories;
  return {
    ...scene,
    library: {
      activeCategory: scene.library?.activeCategory || "basic-shape",
      categories,
      baseShapePresets: normalizeBaseShapePresets(scene.library?.baseShapePresets),
      savedItems: scene.library?.savedItems || []
    }
  };
}

function ShapeGlyph({ type, color, assetId, tint, prefabId, imageType, width, height }: {
  type: ShapeType; color: string; assetId?: number; tint?: boolean; prefabId?: number;
  imageType?: ImageType; width?: number; height?: number;
}) {
  if (type === "prefab" && prefabId) return <div className="glyph glyph-prefab"><PrefabSprite prefabId={prefabId} color={color} /></div>;
  if (type === "image" && assetId) {
    const ratio = width && height ? width / height : 1;
    return <div className="glyph glyph-image">
      <div style={{ width: `${Math.min(1, ratio) * 100}%`, height: `${Math.min(1, 1 / ratio) * 100}%` }}>
        <AssetSprite assetId={assetId} tint={tint} color={color} imageType={imageType} width={width} height={height} />
      </div>
    </div>;
  }
  return (
    <div className={`glyph glyph-${type}`}>
      {type === "triangle" ? <div className="triangle-fill" style={{ background: color }} /> : null}
      {type === "four_point_star" ? <div className="star star-four" style={{ background: color }} /> : null}
      {type === "five_point_star" ? <div className="star star-five" style={{ background: color }} /> : null}
      {type === "ellipse" ? <div className="glyph-fill ellipse" style={{ background: color }} /> : null}
      {type === "rectangle" ? <div className="glyph-fill rectangle" style={{ background: color }} /> : null}
      {type === "ring" ? <div className="glyph-fill ring" style={{ background: ringGradient(color) }} /> : null}
      {type === "textbox" ? <div className="glyph-fill textbox">T</div> : null}
    </div>
  );
}

function InspectorImagePreview({ assetId, imageType, stretchPreviewUrl }: {
  assetId: number; imageType?: ImageType; stretchPreviewUrl?: string;
}) {
  const previewUrl = imageType === "stretch" ? stretchPreviewUrl : undefined;
  return <div className="glyph inspector-image-preview">
    <LibraryAssetThumbnail key={`${assetId}:${previewUrl ?? "basic"}`} assetId={assetId} previewUrl={previewUrl} />
  </div>;
}

/** 素材染色按 RGB 通道乘算，保留原贴图细节和透明度。 */
function AssetSprite({ assetId, tint, color, imageType = "basic", width, height }: {
  assetId: number; tint?: boolean; color: string; imageType?: ImageType; width?: number; height?: number;
}) {
  const filterId = `asset-tint-${useId().replace(/:/g, "")}`;
  const [metadata, setMetadata] = useState<SpriteMeta | null>(null);
  useEffect(() => {
    let active = true;
    if (imageType === "stretch") {
      void loadSpriteMeta(assetId).then((meta) => { if (active) setMetadata(meta); })
        .catch(() => { if (active) setMetadata(null); });
    }
    return () => { active = false; };
  }, [assetId, imageType]);
  if (imageType === "stretch" && metadata?.id === assetId && metadata.stretchable && width && height) {
    return <SlicedSprite assetId={assetId} metadata={metadata} width={width} height={height} tint={tint} color={color} />;
  }
  if (tint && color.toLowerCase() !== "#ffffff") {
    const channels = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16) / 255);
    return (
      <svg className="asset-sprite" width="100%" height="100%" aria-hidden="true">
        <defs>
          <filter id={filterId} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
            <feComponentTransfer>
              <feFuncR type="linear" slope={channels[0]} />
              <feFuncG type="linear" slope={channels[1]} />
              <feFuncB type="linear" slope={channels[2]} />
            </feComponentTransfer>
          </filter>
        </defs>
        <image href={assetMaskUrl(assetId)} width="100%" height="100%" preserveAspectRatio="none" filter={`url(#${filterId})`} />
      </svg>
    );
  }
  return <img className="asset-sprite" src={assetMaskUrl(assetId)} alt="" draggable={false} loading="lazy" decoding="async" />;
}

async function loadSource(sourceType: SourceType, content: string, sourceName: string) {
  const response = await fetch('/api/import', {method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({sourceType, content, sourceName})});
  if (!response.ok) throw new Error(await readApiError(response));
  const data = await response.json() as {scene: SceneDocument; warnings: string[]};
  return {scene:ensureSceneLibrary(data.scene), warnings:data.warnings ?? []};
}

async function readApiError(response: Response) {
  const text = await response.text();
  try {
    const parsed = JSON.parse(text) as { detail?: string };
    if (typeof parsed.detail === "string") {
      return parsed.detail;
    }
  } catch {
    /* 非 JSON 响应体，直接返回原文 */
  }
  return text;
}

async function fetchTextExport(endpoint: string, scene: SceneDocument, signal?: AbortSignal) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ scene }),
    signal
  });
  if (!response.ok) throw new Error(await readApiError(response));
  return await response.text();
}

function extractSvgExportWarning(text: string) {
  const match = text.match(/<!--\s*Miliastra-Warning:\s*([\s\S]*?)\s*-->/);
  return match ? match[1].trim() : null;
}

function normalizeZIndex(elements: SceneElement[]) {
  return elements.map((element, index) => element.zIndex === index ? element : { ...element, zIndex: index });
}

function normalizeCachedImageTypes(scene: SceneDocument): SceneDocument {
  const normalize = (element: SceneElement) => normalizeImageElement(element,
    element.imageAssetId ? readMetaCache(element.imageAssetId) : null);
  const elements = scene.elements.map(normalize);
  const savedItems = scene.library.savedItems.map((item) => {
    if(item.group) {
      const elements=item.group.elements.map(normalize);
      return elements.some((e,i)=>e!==item.group!.elements[i])?{...item,group:{...item.group,elements}}:item;
    }
    const element = item.element ? normalize(item.element) : undefined;
    return element === item.element ? item : { ...item, element };
  });
  const elementsChanged = elements.some((element, index) => element !== scene.elements[index]);
  const libraryChanged = savedItems.some((item, index) => item !== scene.library.savedItems[index]);
  return elementsChanged || libraryChanged ? { ...scene, elements: elementsChanged ? elements : scene.elements,
    library: libraryChanged ? { ...scene.library, savedItems } : scene.library } : scene;
}

function savedItemElements(item: SavedLibraryItem): SceneElement[] {
  return item.group?.elements ?? (item.element ? [item.element] : []);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function normalizeRotation(value: number) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const normalized = ((value + 180) % 360 + 360) % 360 - 180;
  if (Math.abs(normalized + 180) < 1e-9 && value > 0) {
    return 180;
  }
  return Object.is(normalized, -0) ? 0 : normalized;
}

function normalizeElementPatch(patch: ElementPatch) {
  const result = { ...patch };
  for (const key of ["rotation", "rotationX", "rotationY"] as const) {
    if (patch[key] !== undefined) result[key] = normalizeRotation(patch[key]);
  }
  return result;
}

function radiansToDegrees(radians: number) {
  return (radians * 180) / Math.PI;
}

function snapToGrid(value: number, gridSize: number) {
  if (gridSize <= 0) {
    return Math.round(value);
  }
  return Math.round(value / gridSize) * gridSize;
}

function snapAngle(value: number, step: number) {
  if (step <= 0) {
    return value;
  }
  return Math.round(value / step) * step;
}

type SnapResult = {
  x: number;
  y: number;
  guides: GuideLine[];
};

function computeSnapGuides(
  moving: { x: number; y: number; width: number; height: number },
  others: SceneElement[],
  threshold: number
): SnapResult {
  const movingEdges = {
    left: moving.x - moving.width / 2,
    centerX: moving.x,
    right: moving.x + moving.width / 2,
    top: moving.y - moving.height / 2,
    centerY: moving.y,
    bottom: moving.y + moving.height / 2
  };

  let bestDx = threshold + 1;
  let bestDy = threshold + 1;
  let snapX: number | null = null;
  let snapY: number | null = null;
  const guides: GuideLine[] = [];

  const xRefs: { pos: number; key: "left" | "centerX" | "right" }[] = [];
  const yRefs: { pos: number; key: "top" | "centerY" | "bottom" }[] = [];

  for (const el of others) {
    xRefs.push(
      { pos: el.x - el.width / 2, key: "left" },
      { pos: el.x, key: "centerX" },
      { pos: el.x + el.width / 2, key: "right" }
    );
    yRefs.push(
      { pos: el.y - el.height / 2, key: "top" },
      { pos: el.y, key: "centerY" },
      { pos: el.y + el.height / 2, key: "bottom" }
    );
  }

  const movingXKeys: ("left" | "centerX" | "right")[] = ["centerX", "left", "right"];
  const movingYKeys: ("top" | "centerY" | "bottom")[] = ["centerY", "top", "bottom"];

  for (const mk of movingXKeys) {
    const mPos = movingEdges[mk];
    for (const ref of xRefs) {
      const dist = Math.abs(mPos - ref.pos);
      if (dist < bestDx) {
        bestDx = dist;
        snapX = ref.pos - (mPos - moving.x);
        guides.length = 0;
        guides.push({ orientation: "vertical", position: ref.pos });
      } else if (dist === bestDx && snapX !== null) {
        guides.push({ orientation: "vertical", position: ref.pos });
      }
    }
  }

  for (const mk of movingYKeys) {
    const mPos = movingEdges[mk];
    for (const ref of yRefs) {
      const dist = Math.abs(mPos - ref.pos);
      if (dist < bestDy) {
        bestDy = dist;
        snapY = ref.pos - (mPos - moving.y);
        const hGuides = guides.filter((g) => g.orientation === "horizontal");
        hGuides.length = 0;
        guides.push({ orientation: "horizontal", position: ref.pos });
      } else if (dist === bestDy && snapY !== null) {
        guides.push({ orientation: "horizontal", position: ref.pos });
      }
    }
  }

  return {
    x: bestDx <= threshold && snapX !== null ? snapX : moving.x,
    y: bestDy <= threshold && snapY !== null ? snapY : moving.y,
    guides: bestDx <= threshold || bestDy <= threshold ? guides : []
  };
}

function getSceneSourceName(scene: SceneDocument) {
  return scene.meta.sourceName || `scene.${scene.meta.sourceType}`;
}

function getElementBaseName(element: SceneElement, shapeLabels: Record<ShapeType, string>) {
  return element.name || shapeLabels[element.type] || element.id;
}

function getElementDisplayName(element: SceneElement, scene: SceneDocument, shapeLabels: Record<ShapeType, string>) {
  return `L${element.zIndex + 1}-${getSceneSourceName(scene)}-${getElementBaseName(element, shapeLabels)}`;
}

function isBasicShape(type: ShapeType) {
  return (
    type === "ellipse" ||
    type === "rectangle" ||
    type === "triangle" ||
    type === "four_point_star" ||
    type === "five_point_star" ||
    type === "ring" ||
    type === "textbox"
  );
}

function normalizeBaseShapePresets(presets?: LibraryBaseShapePreset[]) {
  const source = Array.isArray(presets) ? presets : [];
  return defaultBaseShapePresets.map((preset) => {
    const matched = source.find((item) => item.type === preset.type);
    return {
      type: preset.type,
      color: matched?.color ?? preset.color,
      width: matched?.width ?? preset.width,
      height: matched?.height ?? preset.height
    };
  });
}

function syncBaseShapePresetColor(
  presets: LibraryBaseShapePreset[] | undefined,
  type: ShapeType,
  color: string
) {
  return normalizeBaseShapePresets(presets).map((preset) =>
    preset.type === type ? { ...preset, color } : preset
  );
}

function ringGradient(color: string) {
  return `radial-gradient(closest-side, transparent 79.5%, ${color} 80.5%, ${color} 100%, transparent 100%)`;
}

function shapeStyle(element: SceneElement) {
  const common = {
    left: `${element.x}px`,
    top: `${element.y}px`,
    width: `${element.width}px`,
    height: `${element.height}px`,
    // Scene rotation is CCW-positive; CSS rotate() appears clockwise on screen.
    transform: `translate(-50%, -50%) ${rotationCss(element)}`,
    opacity: element.opacity,
    zIndex: element.zIndex
  } as const;

  if (element.type === "ellipse") {
    return { ...common, background: element.color, borderRadius: "50%" };
  }
  if (element.type === "triangle" || element.type === "four_point_star" || element.type === "five_point_star") {
    return { ...common, background: "transparent" };
  }
  if (element.type === "ring") {
    return { ...common, background: ringGradient(element.color) };
  }
  if (element.type === "textbox") {
    // The text, stroke and background each carry their own alpha.
    return { ...common, opacity: element.textBox?.visible===false ? 0 : 1, background: "transparent" };
  }
  if (element.type === "image" || element.type === "prefab") {
    return { ...common, background: "transparent" };
  }
  return { ...common, background: element.color };
}

function hexWithAlpha(color: string, opacity: number) {
  const hex = toColorInput(color).replace("#", "");
  const alpha = Math.round(clamp(opacity, 0, 1) * 255)
    .toString(16)
    .padStart(2, "0");
  return `#${hex}${alpha}`;
}

function toColorInput(value: string) {
  if (value.startsWith("#") && (value.length === 7 || value.length === 4)) {
    return value.length === 4
      ? `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`
      : value;
  }
  return "#4f46e5";
}

function formatColorCode(value: string) {
  const normalized = toColorInput(value);
  return normalized.slice(1).toUpperCase();
}

function formatGiaGroupName(value: Date) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const icons: Record<string, JSX.Element> = {
    motion: <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="m14 4 7 8-7 8-7-8zM3 6h5M1 12h3M3 18h5"/></svg>,
    pause: <svg width={size} height={size} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M4.5 3h4v14h-4zm7 0h4v14h-4z"/></svg>,
    sparkle: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 2l1.5 3.5L17 7l-3.5 1.5L12 12l-1.5-3.5L7 7l3.5-1.5L12 2z" />
        <path d="M8 16l1 2 2 1-2 1-1 2-1-2-2-1 2-1 1-2z" />
        <path d="M18 11l.5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5-1.5-.5 1.5-.5.5-1.5z" />
      </svg>
    ),
    github: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 2C6.477 2 2 6.477 2 12c0 4.418 2.865 8.166 6.839 9.489.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.604-3.369-1.342-3.369-1.342-.454-1.155-1.11-1.463-1.11-1.463-.908-.62.069-.608.069-.608 1.003.07 1.531 1.03 1.531 1.03.892 1.529 2.341 1.088 2.91.833.091-.647.349-1.086.635-1.337-2.22-.253-4.555-1.11-4.555-4.943 0-1.091.389-1.984 1.029-2.683-.103-.253-.446-1.27.098-2.647 0 0 .84-.269 2.75 1.025A9.564 9.564 0 0112 4.836c.85.004 1.705.115 2.504.337 1.909-1.294 2.747-1.025 2.747-1.025.546 1.377.203 2.394.1 2.647.64.699 1.028 1.592 1.028 2.683 0 3.842-2.339 4.687-4.566 4.935.359.309.678.917.678 1.847 0 1.335-.012 2.412-.012 2.74 0 .267.18.578.688.48C19.138 20.164 22 16.418 22 12c0-5.523-4.477-10-10-10z" />
      </svg>
    ),
    gitBranch: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="6" y1="3" x2="6" y2="15" />
        <circle cx="18" cy="6" r="3" />
        <circle cx="6" cy="18" r="3" />
        <path d="M18 9a9 9 0 0 1-9 9" />
      </svg>
    ),
    globe: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
        <path d="M2 12h20" />
      </svg>
    ),
    video: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="6" width="14" height="12" rx="2" />
        <path d="M18 9l5-2v10l-5-2" />
      </svg>
    ),
    book: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 19.5A2.5 2.5 0 016.5 17H20" />
        <path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z" />
      </svg>
    ),
    mouse: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="6" y="3" width="12" height="18" rx="6" />
        <line x1="12" y1="7" x2="12" y2="11" />
      </svg>
    ),
    artboard: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <path d="M9 3v18" strokeDasharray="4 4" />
        <path d="M15 3v18" strokeDasharray="4 4" />
      </svg>
    ),
    minus: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="5" y1="12" x2="19" y2="12" />
      </svg>
    ),
    plus: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="12" y1="5" x2="12" y2="19" />
        <line x1="5" y1="12" x2="19" y2="12" />
      </svg>
    ),
    lock: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="5" y="11" width="14" height="10" rx="2" />
        <path d="M7 11V7a5 5 0 0110 0v4" />
      </svg>
    ),
    unlock: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="5" y="11" width="14" height="10" rx="2" />
        <path d="M7 11V7a5 5 0 019.9-1" />
      </svg>
    ),
    magnet: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 8v7a5 5 0 0010 0V8" />
        <path d="M6 8H4v3a6 6 0 0012 0V8h-2" />
        <path d="M9 2v6" />
        <path d="M15 2v6" />
      </svg>
    ),
    help: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <path d="M9.09 9a3 3 0 015.83 1c0 2-3 3-3 3" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    ),
    save: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z" />
        <polyline points="17 21 17 13 7 13 7 21" />
        <path d="M7 3v5h5" />
      </svg>
    ),
    download: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
        <polyline points="7 10 12 15 17 10" />
        <line x1="12" y1="15" x2="12" y2="3" />
      </svg>
    ),
    chevronDown: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="6 9 12 15 18 9" />
      </svg>
    ),
    chevronUp: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="6 15 12 9 18 15" />
      </svg>
    ),
    info: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <line x1="12" y1="16" x2="12" y2="12" />
        <line x1="12" y1="8" x2="12.01" y2="8" />
      </svg>
    ),
    undo: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 14 4 9l5-5" />
        <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11" />
      </svg>
    ),
    redo: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m15 14 5-5-5-5" />
        <path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5v0A5.5 5.5 0 0 0 9.5 20H13" />
      </svg>
    ),
    layers: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" />
        <path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" />
        <path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" />
      </svg>
    ),
    layoutGrid: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
      </svg>
    ),
    upload: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="17 8 12 3 7 8" />
        <line x1="12" y1="3" x2="12" y2="15" />
      </svg>
    ),
    fit: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M8 3H5a2 2 0 0 0-2 2v3" />
        <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
        <path d="M3 16v3a2 2 0 0 0 2 2h3" />
        <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
      </svg>
    ),
    trash: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 6h18" />
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
        <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      </svg>
    ),
    copy: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="9" y="9" width="13" height="13" rx="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </svg>
    ),
    x: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="18" y1="6" x2="6" y2="18" />
        <line x1="6" y1="6" x2="18" y2="18" />
      </svg>
    ),
    arrowTop: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 3h14" />
        <path d="m18 13-6-6-6 6" />
        <path d="M12 7v14" />
      </svg>
    ),
    arrowBottom: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 21h14" />
        <path d="m6 11 6 6 6-6" />
        <path d="M12 21V7" />
      </svg>
    ),
    arrowUp: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m5 12 7-7 7 7" />
        <path d="M12 19V5" />
      </svg>
    ),
    arrowDown: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m19 12-7 7-7-7" />
        <path d="M12 5v14" />
      </svg>
    ),
    hash: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="4" y1="9" x2="20" y2="9" />
        <line x1="4" y1="15" x2="20" y2="15" />
        <line x1="10" y1="3" x2="8" y2="21" />
        <line x1="16" y1="3" x2="14" y2="21" />
      </svg>
    ),
    rotateCw: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
        <path d="M21 3v5h-5" />
      </svg>
    ),
    play: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="6 3 20 12 6 21 6 3" />
      </svg>
    ),
    image: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <circle cx="9" cy="9" r="2" />
        <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
      </svg>
    ),
    code: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="16 18 22 12 16 6" />
        <polyline points="8 6 2 12 8 18" />
      </svg>
    ),
    check: (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="20 6 9 17 4 12" />
      </svg>
    )
  };
  return <span className="icon">{icons[name] ?? null}</span>;
}

export default App;
