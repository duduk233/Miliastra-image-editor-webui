import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowUpRight,
  Columns2,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  Hand,
  ImageDown,
  MapPin,
  MessageSquareText,
  Minus,
  Plus,
  Scan,
  SquareDashed,
  Trash2,
  X,
} from 'lucide-react';
import type { SceneDocument } from './App';
import { useI18n } from './i18n';
import {
  createNote,
  describeNotes,
  editNote,
  hits,
  intents,
  noteLimit,
  outsideCanvas,
  protectedLayers,
  restoreNotes,
  states,
  type Mark,
  type Note,
  type ReviewStore,
} from './artReview';
import { layerIndex, layersOf } from './sceneLayers';
import { annotatedPng, download } from './reviewImage';
import { ReviewCanvas, useArtwork, type Tool } from './ReviewCanvas';
import { fit, focusMark, type View } from './reviewGeometry';
import './artReview.css';

export function ReviewButton({ store, open, disabled }: { store: ReviewStore; open: () => void; disabled: boolean }) {
  const { notes, dirty } = useSyncExternalStore(store.subscribe, store.get);
  const zh = useI18n().lang === 'zh',
    title = zh ? '画布批注' : 'Annotate';
  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  return (
    <button
      className="tool-toggle review-launch"
      title={dirty ? (zh ? '批注有更新，请下载批注 JSON' : 'Review changed. Download review JSON.') : title}
      onClick={open}
      disabled={disabled}
    >
      <MessageSquareText size={15} />
      {title}
      {notes.length > 0 && <b>{notes.length}</b>}
    </button>
  );
}

export type ReviewPosition = { id: string; view: View; compare: boolean; tool: Tool };

export function ArtReviewPanel({
  scene,
  store,
  selection,
  initial,
  close,
  reveal,
}: {
  scene: SceneDocument;
  store: ReviewStore;
  selection: string[];
  initial?: ReviewPosition;
  close: (position?: ReviewPosition) => void;
  reveal: (ids: string[]) => void;
}) {
  const zh = useI18n().lang === 'zh',
    tr = (cn: string, en: string) => (zh ? cn : en);
  const dialog = useRef<HTMLDialogElement>(null),
    file = useRef<HTMLInputElement>(null);
  const { notes, baseline, dirty, revision } = useSyncExternalStore(store.subscribe, store.get);
  const saved = initial && notes.some((n) => n.id === initial.id) ? initial : undefined;
  const [picked, pick] = useState<string | undefined>(() => saved?.id ?? notes[notes.length - 1]?.id);
  const [tool, setTool] = useState<Tool>(saved?.tool ?? 'point');
  const [view, setView] = useState(saved?.view ?? fit);
  const [compare, setCompare] = useState(saved?.compare ?? false);
  const [hidden, hide] = useState(false);
  const [message, say] = useState('');
  const [manualCopy, setManualCopy] = useState('');
  const active = notes.find((n) => n.id === picked) ?? notes[notes.length - 1];
  const leave = () => close(active ? { id: active.id, view, compare, tool } : undefined);
  const before = useArtwork(compare ? baseline : undefined),
    current = useArtwork(scene);
  const { width, height } = scene.canvas;
  const title = tr('画布批注', 'Artwork review');
  const tools = [
    ['point', MapPin, tr('点选', 'Point')],
    ['box', SquareDashed, tr('框选', 'Box')],
    ['arrow', ArrowUpRight, tr('箭头', 'Arrow')],
    ['pan', Hand, tr('平移', 'Pan')],
  ] as const;
  const intentLabel = (v: Note['intent']) =>
    zh ? ['意见', '移动', '调整尺寸', '对齐', '改色', '新增', '删除', '保护'][intents.indexOf(v)] : v;
  const stateLabel = (v: Note['status']) => (zh ? ['待处理', '已修改', '已确认', '需返工'][states.indexOf(v)] : v);
  const { names, index } = useMemo(() => {
    const names = new Map(scene.elements.map((e) => [e.id, e.name]));
    const index = layerIndex(layersOf(scene));
    for (const [id, { node }] of index) if (node.kind === 'group') names.set(id, `▸ ${node.name}`);
    return { names, index };
  }, [scene]);
  const label = (id: string) => `${names.get(id) ?? tr('已移除', 'Missing')} · ${id}`;
  const candidates = useMemo(
    () => (active ? hits(scene, active) : { ids: [], groups: [], inside: [] }),
    [scene, active?.from, active?.to, active?.type]
  );
  const targets = active?.targetIds.filter((id) => index.has(id)) ?? [];
  const selectedTargets = useMemo(() => new Set(active?.targetIds), [active?.targetIds]);
  const summary = (n: Note) => {
    const first = n.targetIds[0];
    const target = first
      ? `${names.get(first) || first}${n.targetIds.length > 1 ? ` +${n.targetIds.length - 1}` : ''}`
      : `${n.from.x}, ${n.from.y}`;
    return `${intentLabel(n.intent)} · ${n.text.trim() || target}`;
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!baseline) setCompare(false);
  }, [baseline]);
  useEffect(() => {
    if (active && !picked) pick(active.id);
  }, [active, picked]);
  useEffect(() => {
    dialog.current?.querySelector('.review-list [aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.id]);
  useEffect(() => {
    setManualCopy('');
    say('');
  }, [notes, scene]);
  function add(mark: Mark) {
    if (notes.length >= noteLimit) {
      say(tr('最多 100 条批注', 'Limit: 100 notes'));
      return;
    }
    const note = createNote(scene, mark);
    store.save([...notes, note], scene);
    pick(note.id);
  }
  function change(patch: Partial<Note>) {
    if (!active) return;
    const next = editNote(active, patch);
    if (
      next.intent === 'protect' &&
      next.targetIds.length >= 5 &&
      (active.intent !== 'protect' || next.targetIds.some((id) => !selectedTargets.has(id))) &&
      !confirm(
        tr(
          `将保护 ${next.targetIds.length} 个图层。AI 将无法修改它们及其子层。继续？`,
          `Protect ${next.targetIds.length} layers and their children from AI edits?`
        )
      )
    )
      return;
    store.save(
      notes.map((n) => (n === active ? next : n)),
      scene
    );
  }
  function remove() {
    store.save(
      notes.filter((n) => n !== active),
      scene
    );
    pick(undefined);
  }
  function clear() {
    if (confirm(tr('清空所有批注及保护设置？请先保存 JSON。', 'Clear all notes and protections? Save JSON first.'))) {
      store.save([]);
      pick(undefined);
    }
  }
  function saveFile() {
    const blob = new Blob([JSON.stringify({ format: 'art-review-v1', width, height, notes })], { type: 'application/json' });
    download(blob, 'art-review.json');
    store.downloaded(revision);
    say(tr('已请求下载 art-review.json，请在下载列表中确认。', 'Requested art-review.json. Check your downloads.'));
  }
  async function load(input: File) {
    const source = store.get();
    try {
      if (input.size > 8 * 1024 * 1024) throw new Error(tr('批注文件不能超过 8 MiB', '8 MiB max'));
      const raw = await input.text();
      if (store.get() !== source || !dialog.current?.open)
        throw new Error(tr('批注已更新，请重新导入', 'Review changed. Retry import.'));
      let restored: Note[];
      try {
        restored = restoreNotes(scene, raw);
      } catch {
        throw new Error(
          tr(
            `请选择 ${width} × ${height} 画布的批注 JSON，检查文件内容和尺寸。`,
            `Check the file. Expected review JSON for a ${width} × ${height} canvas.`
          )
        );
      }
      const missing = describeNotes(scene, restored).filter((n) => n.missingIds.length).length;
      const warnings = [];
      if (missing)
        warnings.push(
          tr(
            `${missing} 条批注有图层未找到，请核对是否为同一作品。`,
            `${missing} notes have missing layers. Check this is the right artwork.`
          )
        );
      if (notes.length) warnings.push(tr('当前批注和对比基准将被替换。', 'Current notes and baseline will be replaced.'));
      if (!warnings.length || confirm([...warnings, tr('继续导入？', 'Continue importing?')].join('\n'))) {
        store.save(restored, scene, true);
        pick(undefined);
        setView(fit);
        setCompare(false);
        hide(false);
      }
    } catch (error) {
      say(error instanceof Error ? error.message : String(error));
    }
  }
  async function copy() {
    const prompt =
      tr(
        '请先读取 get_annotations 核对最新版。只处理待处理和需返工项，不要重复执行已修改、已确认的操作。保留保护图层，遵守 AI 编辑范围。先预演，修改后逐条回复。',
        'Check get_annotations first. Act only on pending and rework notes. Do not repeat changed or confirmed edits. Respect protected layers and aiScope. Preview edits and reply to each note after editing.'
      ) +
      '\n' +
      JSON.stringify(
        {
          width,
          height,
          reviewRevision: revision,
          coordinates: 'top-left, pixels, +y down',
          protectedIds: protectedLayers(notes),
          notes: describeNotes(scene, notes),
        },
        null,
        2
      );
    try {
      await navigator.clipboard.writeText(prompt);
      say(tr('已复制，请粘贴到 AI 对话', 'Copied. Paste in the AI chat.'));
    } catch {
      setManualCopy(prompt);
      say(tr('请手动复制下方内容', 'Copy the text below manually.'));
    }
  }
  function adjust(id: string, mark: Mark) {
    if (active?.id === id) change(mark);
  }
  const shared = {
    view,
    setView,
    notes: hidden ? [] : notes,
    active: hidden ? undefined : active,
    onMark: add,
    onPick: pick,
    onAdjust: adjust,
  };
  function zoomBy(factor: number) {
    const zoom = Math.max(0.25, Math.min(12, view.zoom * factor));
    setView({ ...view, zoom });
  }
  return (
    <dialog
      className="art-review"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        leave();
      }}
    >
      <header>
        <strong>{title}</strong>
        <div className="review-tools">
          {tools.map(([id, Icon, name]) => (
            <button
              key={id}
              aria-pressed={(hidden ? 'pan' : tool) === id}
              onClick={() => {
                hide(false);
                setTool(id);
              }}
            >
              <Icon size={15} />
              {name}
            </button>
          ))}
          <button onClick={() => zoomBy(0.8)} aria-label={tr('缩小', 'Zoom out')}>
            <Minus size={14} />
          </button>
          <button onClick={() => setView(fit)} title={tr('适应窗口', 'Fit')}>
            <Scan size={15} />
            {Math.round(view.zoom * 100)}%
          </button>
          <button onClick={() => zoomBy(1.25)} aria-label={tr('放大', 'Zoom in')}>
            <Plus size={14} />
          </button>
          <button
            onClick={() => hide(!hidden)}
            aria-label={hidden ? tr('显示批注', 'Show marks') : tr('隐藏批注', 'Hide marks')}
          >
            {hidden ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
          <button aria-pressed={compare} disabled={!baseline} onClick={() => setCompare(!compare)}>
            <Columns2 size={15} />
            {tr('前后对比', 'Compare')}
          </button>
        </div>
        <button onClick={leave} aria-label={tr('返回编辑', 'Back to editor')}>
          <X size={18} />
        </button>
      </header>
      <div className="review-body">
        <section className="review-stage">
          {compare && baseline && (
            <ReviewCanvas
              {...shared}
              scene={baseline}
              frame={before}
              label={tr('批注开始时', 'Review baseline')}
              tool="pan"
            />
          )}
          <ReviewCanvas
            {...shared}
            scene={scene}
            frame={current}
            label={tr('当前画布 · 静态姿态', 'Current · Setup pose')}
            tool={hidden ? 'pan' : tool}
          />
        </section>
        <aside>
          <div className="review-file">
            <strong>
              {tr('批注', 'Notes')} · {notes.length}
            </strong>
            <button disabled={!notes.length} onClick={clear}>
              {tr('清空', 'Clear')}
            </button>
            <button onClick={() => file.current?.click()}>{tr('导入', 'Load')}</button>
            <input
              hidden
              type="file"
              ref={file}
              accept=".json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void load(f);
                e.target.value = '';
              }}
            />
            <button disabled={!notes.length} className={dirty ? 'review-unsaved' : ''} onClick={saveFile}>
              {tr('保存 JSON', 'Save JSON')}
            </button>
          </div>
          {!active && (
            <div className="review-empty">
              <MessageSquareText size={28} />
              <strong>{tr('在画布上点一下，留下意见', 'Click the canvas to leave a note')}</strong>
              <p>
                {tr(
                  '拖框选中多个图层，或画箭头指定移动方向。可从重叠的图层和组中选择目标。',
                  'Draw a box across layers or an arrow to suggest a move. Pick overlapping layers or their groups.'
                )}
              </p>
            </div>
          )}
          <div className="review-list">
            {notes.map((n, i) => (
              <button
                key={n.id}
                aria-pressed={active === n}
                onClick={() => {
                  hide(false);
                  pick(n.id);
                  setView(focusMark(view, n, scene.canvas));
                }}
                title={summary(n)}
              >
                <b>{i + 1}</b>
                <span>{summary(n)}</span>
                <small>
                  {n.author === 'ai' ? 'AI · ' : ''}
                  {stateLabel(n.status)}
                </small>
              </button>
            ))}
          </div>
          {active && (
            <div className="review-form" key={active.id}>
              <div className="review-row">
                <strong>
                  #{notes.indexOf(active) + 1} · {active.from.x}, {active.from.y}
                </strong>
                {active.type === 'arrow' && (
                  <code>
                    Δ {active.to.x - active.from.x}, {active.to.y - active.from.y}
                  </code>
                )}
                {active.type === 'box' && (
                  <code>
                    {Math.abs(active.to.x - active.from.x)} × {Math.abs(active.to.y - active.from.y)}
                  </code>
                )}
                <button onClick={remove} aria-label={tr('删除批注', 'Remove note')}>
                  <Trash2 size={15} />
                </button>
              </div>
              <div className="review-row">
                <select
                  aria-label={tr('修改意图', 'Intent')}
                  value={active.intent}
                  onChange={(e) => {
                    const intent = e.target.value as Note['intent'];
                    change({
                      intent,
                      color: intent === 'color' ? '#356859' : undefined,
                      ...(intent === 'add' ? { targetIds: [] } : {}),
                    });
                  }}
                >
                  {intents.map((i) => (
                    <option key={i} value={i}>
                      {intentLabel(i)}
                    </option>
                  ))}
                </select>
                {active.intent === 'color' && (
                  <input
                    type="color"
                    aria-label={tr('目标颜色', 'Color')}
                    value={active.color ?? '#356859'}
                    onChange={(e) => change({ color: e.target.value })}
                  />
                )}
                <select
                  aria-label={tr('处理状态', 'Status')}
                  value={active.status}
                  onChange={(e) => change({ status: e.target.value as Note['status'] })}
                >
                  {states.map((s) => (
                    <option key={s} value={s}>
                      {stateLabel(s)}
                    </option>
                  ))}
                </select>
              </div>
              <textarea
                aria-label={tr('批注意见', 'Feedback')}
                placeholder={tr('想改哪里？哪些细节要保留？', 'What should change or stay?')}
                maxLength={2000}
                value={active.text}
                onChange={(e) => change({ text: e.target.value })}
              />
              {active.reply && (
                <div className="review-reply">
                  {active.previousReply ? tr('上一轮 AI 回复', 'Previous AI reply') : 'AI'} · {active.reply}
                </div>
              )}
              <div className="review-row">
                <span>
                  {tr('绑定图层', 'Targets')} · {targets.length}
                </span>
                <button
                  disabled={!targets.length}
                  onClick={() => {
                    leave();
                    reveal(targets);
                  }}
                >
                  <Crosshair size={14} />
                  {tr('定位到图层', 'Reveal layers')}
                </button>
              </div>
              {active.type === 'box' && (
                <div className="review-row review-range">
                  <button onClick={() => change({ targetIds: candidates.inside })}>
                    {tr('完全包含', 'Inside')} · {candidates.inside.length}
                  </button>
                  <button onClick={() => change({ targetIds: candidates.ids })}>
                    {tr('相交', 'Intersecting')} · {candidates.ids.length}
                  </button>
                </div>
              )}
              <select
                aria-label={tr('绑定图层', 'Targets')}
                value={active.targetIds.length === 1 ? 'id:' + active.targetIds[0] : active.targetIds.length ? 'set' : ''}
                onChange={(e) => {
                  const v = e.target.value;
                  change({
                    targetIds: v === 'all' ? candidates.ids : v === 'selection' ? selection : v ? [v.slice(3)] : [],
                  });
                }}
              >
                <option value="">{tr('仅标记位置', 'Position only')}</option>
                {active.targetIds.length > 1 && (
                  <option value="set" disabled>
                    {tr('已绑定', 'Bound')} · {active.targetIds.length}
                  </option>
                )}
                {!!selection.length && (
                  <option value="selection">
                    {tr('使用编辑器选区', 'Editor selection')} · {selection.length}
                  </option>
                )}
                {!!candidates.ids.length && (
                  <option value="all">
                    {tr('全部命中图层', 'All hits')} · {candidates.ids.length}
                  </option>
                )}
                {[...new Set([...candidates.ids, ...candidates.groups, ...active.targetIds])].map((id) => (
                  <option key={id} value={'id:' + id} disabled={!index.has(id)}>
                    {label(id)}
                  </option>
                ))}
              </select>
              {(active.type === 'box' || active.targetIds.length > 1) && (
                <details className="review-targets">
                  <summary>{tr('逐层选择', 'Choose individual layers')}</summary>
                  <div>
                    {[...new Set([...candidates.ids, ...active.targetIds])].map((id) => (
                      <label key={id} title={label(id)}>
                        <input
                          type="checkbox"
                          checked={selectedTargets.has(id)}
                          onChange={(e) =>
                            change({
                              targetIds: e.target.checked
                                ? [...active.targetIds, id]
                                : active.targetIds.filter((v) => v !== id),
                            })
                          }
                        />
                        <span>{label(id)}</span>
                      </label>
                    ))}
                  </div>
                </details>
              )}
              {(targets.length < active.targetIds.length || (active.referenceId && !index.has(active.referenceId))) && (
                <small role="status">
                  {tr('部分图层已移除，保留原 ID 供核对。', 'Missing layers: original IDs retained.')}
                </small>
              )}
              {outsideCanvas(scene.canvas, active) && (
                <small role="status">
                  {tr('原始标记超出当前画布，请核对尺寸。', 'Mark outside current canvas. Check the canvas size.')}
                </small>
              )}
              {active.intent === 'protect' && (
                <small role="status">
                  {targets.length
                    ? tr('已阻止 AI 修改绑定图层及其子层。', 'AI edits to these layers and descendants are blocked.')
                    : tr('请先绑定图层，坐标不会生效。', 'Bind a layer to enable protection.')}
                </small>
              )}
              {(active.intent === 'align' || active.intent === 'color' || active.type === 'arrow' || active.referenceId) && (
                <select
                  aria-label={tr('参考图层', 'Reference')}
                  value={active.referenceId ?? ''}
                  onChange={(e) => change({ referenceId: e.target.value || undefined })}
                >
                  <option value="">{tr('参考图层（可选）', 'Reference (optional)')}</option>
                  {active.referenceId && !index.has(active.referenceId) && (
                    <option disabled value={active.referenceId}>
                      {label(active.referenceId)}
                    </option>
                  )}
                  {[...names.keys()].map((id) => (
                    <option key={id} value={id}>
                      {label(id)}
                    </option>
                  ))}
                </select>
              )}
              <div className="review-row">
                <button onClick={() => change({ status: 'rework' })} aria-pressed={active.status === 'rework'}>
                  {tr('需返工', 'Rework')}
                </button>
                <button onClick={() => change({ status: 'confirmed' })} aria-pressed={active.status === 'confirmed'}>
                  {tr('确认完成', 'Confirm')}
                </button>
              </div>
            </div>
          )}
          <footer>
            <small>
              {dirty
                ? tr('批注有更新，刷新前请保存批注 JSON。', 'Review changed. Save review JSON before reloading.')
                : tr('批注仅保留在当前标签页。', 'Notes stay in this tab only.')}{' '}
              {tr('WebMCP 可即时读取。', 'WebMCP can read live notes.')}
            </small>
            {message && <div role="status">{message}</div>}
            {manualCopy && <textarea readOnly onFocus={(e) => e.target.select()} value={manualCopy} />}
            <div className="review-row">
              <button
                disabled={!current?.src || !notes.length}
                onClick={() =>
                  void annotatedPng(current!.src!, width, height, notes, notes.map(summary)).catch((e) => say(String(e)))
                }
              >
                <ImageDown size={15} />
                {tr('批注 PNG', 'PNG')}
              </button>
              <button className="primary" disabled={!notes.length} onClick={copy}>
                <Copy size={15} />
                {tr('复制给 AI', 'Copy for AI')}
              </button>
            </div>
          </footer>
        </aside>
      </div>
      <div className="review-tip">
        {tr(
          '滚轮缩放 · Alt 拖动平移 · 拖动编号或端点调整标记，保留原绑定 · Shift 在同处加批注 · 虚线表示绑定范围',
          'Wheel to zoom · Alt-drag to pan · Drag numbers or handles to adjust marks without rebinding · Shift to overlap · Dashes show targets'
        )}
      </div>
    </dialog>
  );
}
