import { type CSSProperties, type ReactNode } from "react";
import type { SceneElement } from "./App";
import { useMaskPreview } from "./useMaskPreview";
import { useI18n } from "./i18n";
import { rotationCss } from "./rotation";
import { elementNearClipCss } from "./depthClip";
import { MASK_POLYGONS } from "./maskShapes";
import type { MaskPreview, MaskParentScale } from "./maskPreview";
import { luaMaskActive, luaMaskOf, maskPreviewable } from "./luaMask";

export function LuaMaskPreview({ element, appearance, children, guides = false, zoom = 1, editing = false, parentScale }: {
  element: SceneElement; appearance: CSSProperties; children: ReactNode;
  guides?: boolean;
  zoom?: number;
  editing?: boolean;
  parentScale?: MaskParentScale;
}) {
  const mask = element.luaMask;
  // 未启用时，编辑中的选中图元仍按当前配置实时预览；状态标识显示在属性面板。
  const previewing = editing && !luaMaskActive(mask) && maskPreviewable(mask);
  const value = previewing ? { ...luaMaskOf(mask), enabled: true } : mask;
  const { preview, loading, failed } = useMaskPreview(element, value, guides, parentScale);
  const { t } = useI18n();
  // Near-plane clipping is a camera test on the face itself. Apply it inside the
  // element transform so masks, fills and shape outlines are cut as one plane,
  // without moving the box, layer order or saved transforms.
  const nearClip = elementNearClipCss(element);
  const visual = <div className="shape-content" style={{ ...appearance, position: "absolute", left: "50%", top: "50%",
    width: element.width, height: element.height, transform: `translate(-50%, -50%) ${rotationCss(element)}`,
    pointerEvents: "none", zIndex: 0, ...(nearClip ? { clipPath: nearClip, WebkitClipPath: nearClip } : {}) }}>{children}</div>;
  if (!preview) return <>{visual}{loading || failed ? <span className="mask-preview-status" role="status">{t(loading ? "luaMask.loadingPreview" : "luaMask.failedPreview")}</span> : null}</>;
  const maskStyle = {
    maskImage: preview.image, WebkitMaskImage: preview.image,
    maskSize: "100% 100%", WebkitMaskSize: "100% 100%",
    maskRepeat: "no-repeat", WebkitMaskRepeat: "no-repeat", maskMode: "alpha"
  } as CSSProperties;
  if (guides && preview.guides) return <div className="lua-mask-guides" style={{ position: "absolute", left: "50%", top: "50%",
    width: preview.width, height: preview.height, transform: "translate(-50%, -50%)", pointerEvents: "none" }}>
    <div className="lua-mask-preview" style={{ position: "absolute", inset: 0, ...maskStyle }}>{visual}</div>
    <MaskOutline preview={preview} imageId={mask?.imageId ?? 100001} zoom={zoom} />
  </div>;
  return <div className="lua-mask-preview" data-mask-preview={mask?.enableSoftEdge && mask.softEdgeMode === "Percentage" ? "percentage" : "pixel"} style={{
    position: "absolute", left: "50%", top: "50%", width: preview.width, height: preview.height,
    transform: "translate(-50%, -50%)", pointerEvents: "none", ...maskStyle
  }}>{visual}</div>;
}

function MaskOutline({ preview, imageId, zoom }: { preview: MaskPreview; imageId: number; zoom: number }) {
  const frame = preview.guides!;
  const { x, y, width, height } = frame;
  const shape = imageId === 100001 ? <rect x={x} y={y} width={width} height={height} /> :
    imageId === 100002 || imageId === 100006 ? <>
      <ellipse cx={x + width / 2} cy={y + height / 2} rx={width / 2} ry={height / 2} />
      {imageId === 100006 ? <ellipse cx={x + width / 2} cy={y + height / 2} rx={width * .4} ry={height * .4} /> : null}
    </> : MASK_POLYGONS[imageId] ? <polygon points={MASK_POLYGONS[imageId].map(([px, py]) => `${x + px * width},${y + py * height}`).join(" ")} /> :
      <path d={frame.path} transform={`translate(${x} ${y}) scale(${width / frame.pathWidth} ${height / frame.pathHeight})`} />;
  // CSS canvas zoom sits outside the SVG viewport; non-scaling-stroke alone does
  // not compensate it. Set actual screen-pixel line widths through this factor.
  return <svg className="mask-guide-outline" viewBox={`${-preview.width / 2} ${-preview.height / 2} ${preview.width} ${preview.height}`} aria-hidden="true"
    style={{ "--mask-stroke": `${1 / zoom}px`, "--mask-dash": `${4 / zoom}px ${4 / zoom}px` } as CSSProperties}>
    <g className="mask-outline-dark">{shape}</g><g className="mask-outline-light">{shape}</g>
  </svg>;
}
