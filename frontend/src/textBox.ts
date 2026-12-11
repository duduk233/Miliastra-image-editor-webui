import type { SceneElement, TextBoxSettings } from './App';

export const DEFAULT_TEXTBOX: TextBoxSettings = {
  text: "",
  fontSize: 20,
  autoSize: true,
  minFontSize: 12,
  textColor: "#ffffff",
  textOpacity: 1,
  bgColor: "#ffffff",
  bgOpacity: 0,
  outlineEnabled: true,
  outlineColor: "#333333",
  outlineOpacity: 0.2,
  alignH: "left",
  alignV: "top",
  anchorType: "center",
  visible: true,
  scaleX: 1,
  scaleY: 1,
  anchorMinX: 0.5,
  anchorMinY: 0.5,
  anchorMaxX: 0.5,
  anchorMaxY: 0.5,
  pivotX: 0.5,
  pivotY: 0.5
};

export function textBoxOf(element: SceneElement): TextBoxSettings {
  const merged = {
    ...DEFAULT_TEXTBOX,
    textColor: element.color || DEFAULT_TEXTBOX.textColor,
    textOpacity: element.opacity ?? DEFAULT_TEXTBOX.textOpacity,
    ...element.textBox
  };
  const looksCustom =
    merged.anchorMinX !== 0.5 ||
    merged.anchorMinY !== 0.5 ||
    merged.anchorMaxX !== 0.5 ||
    merged.anchorMaxY !== 0.5;
  return {
    ...merged,
    anchorType: element.textBox?.anchorType ?? (looksCustom ? "custom" : "center")
  };
}

type RichTextSpan = {
  text: string;
  color?: string;
  italic: boolean;
  size?: number;
};

const NAMED_RICH_COLORS: Record<string, string> = {
  red: "#ff0000",
  green: "#00ff00",
  blue: "#0000ff",
  black: "#000000",
  white: "#ffffff",
  yellow: "#ffff00",
  cyan: "#00ffff",
  magenta: "#ff00ff",
  orange: "#ffa500",
  gray: "#808080",
  grey: "#808080"
};

function parseRichColor(value: string): string | undefined {
  const raw = value.trim().toLowerCase();
  if (!raw) {
    return undefined;
  }
  if (NAMED_RICH_COLORS[raw]) {
    return NAMED_RICH_COLORS[raw];
  }
  if (/^#?[0-9a-f]{6}$/i.test(raw)) {
    return raw.startsWith("#") ? raw : `#${raw}`;
  }
  if (/^#?[0-9a-f]{3}$/i.test(raw)) {
    const hex = raw.replace("#", "");
    return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  return undefined;
}

export function parseRichText(source: string): RichTextSpan[] {
  const spans: RichTextSpan[] = [];
  const colorStack: string[] = [];
  const sizeStack: number[] = [];
  let italic = 0;
  const tokenRe = /<\/?(?:color|i|size)(?:\s*=\s*[^>]*)?>/gi;
  let last = 0;
  let match: RegExpExecArray | null;

  const pushText = (text: string) => {
    if (!text) {
      return;
    }
    spans.push({
      text,
      color: colorStack[colorStack.length - 1],
      italic: italic > 0,
      size: sizeStack[sizeStack.length - 1]
    });
  };

  while ((match = tokenRe.exec(source))) {
    pushText(source.slice(last, match.index));
    const token = match[0];
    const closing = token.startsWith("</");
    const name = token.replace(/^<\/?/, "").replace(/>$/, "").split("=")[0].trim().toLowerCase();
    const value = token.includes("=") ? token.replace(/^<[^=]*=\s*/, "").replace(/>$/, "").trim() : "";
    if (name === "color") {
      if (closing) {
        colorStack.pop();
      } else {
        const color = parseRichColor(value);
        if (color) {
          colorStack.push(color);
        }
      }
    } else if (name === "i") {
      italic += closing ? -1 : 1;
      if (italic < 0) {
        italic = 0;
      }
    } else if (name === "size") {
      if (closing) {
        sizeStack.pop();
      } else {
        const size = Number.parseFloat(value);
        if (Number.isFinite(size) && size > 0) {
          sizeStack.push(size);
        }
      }
    }
    last = match.index + token.length;
  }
  pushText(source.slice(last));
  return spans.length ? spans : [{ text: source, italic:false }];
}
