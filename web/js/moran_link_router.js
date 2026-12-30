import { app } from "/scripts/app.js";

/* 墨染星河 · PCB 电路走线 (Moran LinkRouter)
 *
 * v3（2026-12-30）：
 * 1) 走线为 PCB 正交直角折线（水平出槽 → 中间竖段 → 水平入槽），折角 r=6 圆弧；
 *    细线：主线 1.6px、光晕 3px/0.10。
 * 2) 流光仅在单击选中某个节点时，该节点关联连线才叠加白色流动流光；未选中全部静止。
 * 3) 自绘折线与原生贝塞尔形状不同，包裹层临时把 links_render_mode 设为隐藏(-1)、
 *    退出时恢复原模式，避免原生曲线和 PCB 折线叠成双线；嵌套包裹用深度计数兜底。
 * 4) 无选中节点时动画循环不主动重绘；原型 + 实例双挂链式包裹，被覆盖后兜底重包。
 */

const SETTING_ID = "Moran.LinkRouter.Enable";
const THEME_ID = "Moran.LinkRouter.Theme";
const WIDTH_ID = "Moran.LinkRouter.LineWidth";
const CORNER_ID = "Moran.LinkRouter.CornerRadius";
const FPS = 24;
// 拐角圆角半径默认值（像素），可调范围 0~25；0 为直角折线
const DEFAULT_CORNER_R = 6;
// 原生连线渲染模式：HIDDEN_LINK=-1（drawConnections 开头据此直接返回，不画原生贝塞尔）
const HIDDEN_LINK = -1;
// 嵌套包裹时的隐藏深度：仅最外层隐藏原生曲线、退出最外层时才恢复，避免内层把恢复值带成 -1
let linkRenderDepth = 0;

// 运行时取真实 app 实例：避免扩展脚本早期加载时 shim 占位对象导致 app.canvas / settings 取不到
function getApp() {
    return app || (window.comfyAPI && window.comfyAPI.app && window.comfyAPI.app.app) || null;
}

function isEnabled() {
    try {
        return getApp().ui.settings.getSettingValue(SETTING_ID) !== false;
    } catch {
        return true;
    }
}

// 主题：配色(colors) + 发光(glow) + 流光(flow) 风格参数；缺省回退现版 PCB 克制风格
// glow.blur=0 表示不用 shadowBlur 外发光，只靠描边宽度出淡光晕；flow 流光沿用现版“仅选中节点关联线流动”
const THEMES = {
    "默认配色": {
        colors: { CONDITIONING: "#eab308", MODEL: "#a855f7", LATENT: "#ec4899", CLIP: "#22c55e", VAE: "#ef4444", __default: "#3b82f6" },
        glow: { blur: 0, alpha: 0.10, widthScale: 1.9 },
        flow: { dash: [10, 26], speed: 200, alpha: 0.9, widthScale: 0.75 },
    },
    "墨染青金": {
        colors: { CONDITIONING: "#d4a017", MODEL: "#7c5cbf", LATENT: "#d65a8e", CLIP: "#16a37a", VAE: "#c0403a", __default: "#2b8aa8" },
        glow: { blur: 0, alpha: 0.10, widthScale: 1.9 },
        flow: { dash: [10, 26], speed: 200, alpha: 0.9, widthScale: 0.75 },
    },
    "赛博霓虹": {
        colors: { CONDITIONING: "#ffd400", MODEL: "#b45cff", LATENT: "#ff4fa3", CLIP: "#22e588", VAE: "#ff5252", __default: "#2bb8ff" },
        glow: { blur: 12, alpha: 0.40, widthScale: 2.0 },
        flow: { dash: [30, 180], speed: 300, alpha: 0.9, widthScale: 1.0 },
    },
};
const THEME_OPTIONS = Object.keys(THEMES);
const DEFAULT_LINE_WIDTH = 1.6;

// 当前主题完整配置（兜底回第一套）
function getThemeEntry() {
    try {
        const v = getApp().ui.settings.getSettingValue(THEME_ID);
        if (v && THEMES[v]) return THEMES[v];
    } catch { /* 忽略 */ }
    return THEMES[THEME_OPTIONS[0]];
}

// 主线宽（滑块值，兜底默认值；过小数值视为异常）
function getLineWidth() {
    try {
        const v = parseFloat(getApp().ui.settings.getSettingValue(WIDTH_ID));
        if (isFinite(v) && v > 0.2) return v;
    } catch { /* 忽略 */ }
    return DEFAULT_LINE_WIDTH;
}

// 拐角圆角半径（滑块值，兜底默认值；钳制在 0~25 像素，非法值回默认）
function getCornerRadius() {
    try {
        const v = parseFloat(getApp().ui.settings.getSettingValue(CORNER_ID));
        if (isFinite(v)) return Math.min(25, Math.max(0, v));
    } catch { /* 忽略 */ }
    return DEFAULT_CORNER_R;
}

function getLGraphCanvas() {
    return (window.LiteGraph && window.LiteGraph.LGraphCanvas) || window.LGraphCanvas || null;
}

function linkColor(type) {
    const map = getThemeEntry().colors;
    return map[type] || map.__default;
}

// 读取当前画布选中节点 id 集合（流光只在选中节点关联线上流动）
function selectedNodeIds(canvas) {
    const set = new Set();
    try {
        const sv = canvas && canvas.selectionView;
        const nodes = sv && sv.selectedNodes;
        if (nodes) Object.values(nodes).forEach((n) => { if (n && n.id != null) set.add(n.id); });
    } catch { /* 忽略 */ }
    return set;
}

// PCB 正交走线：水平出槽 → 中间竖段 → 水平入槽，两个折角用 r 半径圆弧；r 由全局圆角设置控制
function tracePcb(ctx, p1, p2, r) {
    r = (isFinite(r) && r >= 0) ? Math.min(25, r) : DEFAULT_CORNER_R;
    const midX = (p1.x + p2.x) / 2;
    const dy = p2.y - p1.y;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    if (Math.abs(dy) < 4) {
        ctx.lineTo(p2.x, p2.y);
        return;
    }
    const sign = dy > 0 ? 1 : -1;
    const hOut = midX >= p1.x ? 1 : -1;
    const hIn = p2.x >= midX ? 1 : -1;

    // 上折角（水平段 → 垂直段）
    const Ax = midX, Ay = p1.y;
    ctx.lineTo(Ax - hOut * r, Ay);
    ctx.quadraticCurveTo(Ax, Ay, Ax, Ay + sign * r);

    // 垂直段
    const Bx = midX, By = p2.y;
    ctx.lineTo(Bx, By - sign * r);

    // 下折角（垂直段 → 水平段）
    ctx.quadraticCurveTo(Bx, By, Bx + hIn * r, By);
    ctx.lineTo(p2.x, p2.y);
}

// 画一条 PCB 电路走线：细纯色主体；仅选中节点关联线叠加流动流光
function drawMoranLinks(ctx, graph, canvas) {
    if (!ctx || !graph) return;
    const time = performance.now() / 1000;
    const links = graph.links;
    if (!links) return;

    const selected = selectedNodeIds(canvas);
    const anySelected = selected.size > 0;

    // 主题风格参数：发光、流光按当前主题配置；主线宽来自滑块；拐角圆角来自全局圆角设置
    const entry = getThemeEntry();
    const mainW = getLineWidth();
    const cornerR = getCornerRadius();
    const glowW = mainW * entry.glow.widthScale;
    const flowW = mainW * entry.flow.widthScale;

    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    for (const link_id in links) {
        const link = links[link_id];
        if (!link) continue;

        const originNode = graph.getNodeById(link.origin_id);
        const targetNode = graph.getNodeById(link.target_id);
        if (!originNode || !targetNode) continue;

        const startPos = originNode.getConnectionPos(false, link.origin_slot);
        const endPos = targetNode.getConnectionPos(true, link.target_slot);
        const p1 = { x: startPos[0], y: startPos[1] };
        const p2 = { x: endPos[0], y: endPos[1] };

        const color = linkColor(link.type);
        const active = anySelected && (selected.has(link.origin_id) || selected.has(link.target_id));

        // 发光层：默认/青金为淡描边光晕；赛博霓虹带 shadowBlur 外发光
        tracePcb(ctx, p1, p2, cornerR);
        ctx.lineWidth = glowW;
        ctx.strokeStyle = color;
        ctx.globalAlpha = entry.glow.alpha;
        ctx.shadowColor = entry.glow.blur ? color : "transparent";
        ctx.shadowBlur = entry.glow.blur;
        ctx.setLineDash([]);
        ctx.stroke();

        // 实心主线（清掉外发光，避免主线也被晕染开）
        tracePcb(ctx, p1, p2, cornerR);
        ctx.shadowBlur = 0;
        ctx.lineWidth = mainW;
        ctx.globalAlpha = 1;
        ctx.stroke();

        // 流光层：仅选中节点关联的线流动，虚线/速度/粗细按主题
        if (active) {
            tracePcb(ctx, p1, p2, cornerR);
            ctx.lineWidth = flowW;
            ctx.strokeStyle = "#ffffff";
            ctx.globalAlpha = entry.flow.alpha;
            ctx.setLineDash(entry.flow.dash);
            ctx.lineDashOffset = -time * entry.flow.speed;
            ctx.stroke();
        }
    }
    ctx.restore();
}

let protoWrapped = false;

// 把包装同时挂到原型（新实例兜底）和当前画布实例（覆盖别人的自有遮蔽）
function ensureHook() {
    const LGraphCanvas = getLGraphCanvas();
    if (!LGraphCanvas) return false;

    // 原型只打一次
    if (!protoWrapped) {
        const origProto = LGraphCanvas.prototype.drawConnections;
        LGraphCanvas.prototype.drawConnections = function (ctx) {
            const enabled = isEnabled();
            const savedMode = this.links_render_mode;
            if (enabled) {
                if (linkRenderDepth === 0) this.links_render_mode = HIDDEN_LINK;
                linkRenderDepth++;
            }
            try {
                origProto?.apply(this, arguments);
            } finally {
                if (enabled) {
                    linkRenderDepth--;
                    if (linkRenderDepth === 0) this.links_render_mode = savedMode;
                }
            }
            if (!enabled) return;
            const g = this.graph || (getApp() && getApp().graph);
            if (!g || !g.links) return;
            drawMoranLinks(ctx || this.bgctx, g, this);
        };
        protoWrapped = true;
    }

    // 实例兜底：只在实例已有自有方法（被别的扩展包裹）时再链式包一层，避免和原型重复画。
    // 注意：以方法自身的 _moranLinkRouter 标记为准，被别的扩展换回原生/覆盖后能自动重包。
    const appInst = getApp();
    const canvas = appInst && appInst.canvas;
    if (!canvas) return true;

    const current = canvas.drawConnections;
    const ours = typeof current === "function" && current._moranLinkRouter;
    if (!ours) {
        const orig = current;
        const wrapper = function (ctx) {
            const enabled = isEnabled();
            const savedMode = this.links_render_mode;
            if (enabled) {
                if (linkRenderDepth === 0) this.links_render_mode = HIDDEN_LINK;
                linkRenderDepth++;
            }
            try {
                orig?.apply(this, arguments);
            } finally {
                if (enabled) {
                    linkRenderDepth--;
                    if (linkRenderDepth === 0) this.links_render_mode = savedMode;
                }
            }
            if (!enabled) return;
            const g = this.graph || (getApp() && getApp().graph);
            if (!g || !g.links) return;
            drawMoranLinks(ctx || this.bgctx, g, this);
        };
        wrapper._moranLinkRouter = true;
        canvas.drawConnections = wrapper;
        canvas._moranWrapped = true;
    }
    return true;
}

app.registerExtension({
    name: "Moran.LinkRouter",

    async setup() {
        const appInst = getApp();
        const refresh = () => {
            const a = getApp();
            if (a.canvas) a.canvas.setDirty(true, true);
        };
        try {
            appInst.ui.settings.addSetting({
                id: SETTING_ID,
                category: ["墨染", "连线特效", "启用"],
                name: "启用 PCB 电路走线",
                type: "boolean",
                defaultValue: true,
                onChange: refresh,
            });
            appInst.ui.settings.addSetting({
                id: THEME_ID,
                category: ["墨染", "连线特效", "配色"],
                name: "配色主题",
                type: "combo",
                options: THEME_OPTIONS,
                defaultValue: THEME_OPTIONS[0],
                onChange: refresh,
            });
            appInst.ui.settings.addSetting({
                id: WIDTH_ID,
                category: ["墨染", "连线特效", "线宽"],
                name: "线条粗细",
                type: "slider",
                defaultValue: DEFAULT_LINE_WIDTH,
                attrs: { min: 0.6, max: 4, step: 0.1 },
                onChange: refresh,
            });
            appInst.ui.settings.addSetting({
                id: CORNER_ID,
                category: ["墨染", "连线特效", "圆角"],
                name: "拐角圆角半径",
                type: "slider",
                defaultValue: DEFAULT_CORNER_R,
                attrs: { min: 0, max: 25, step: 0.5 },
                onChange: refresh,
            });
        } catch (e) {}

        // 等待 LiteGraph / 画布实例就绪，再打补丁；失败继续轮询
        const waitForReady = () => {
            if (!ensureHook()) setTimeout(waitForReady, 300);
        };
        waitForReady();

        // 【性能优化】只在特效开启、连线可见且确有连线时，按帧率强制重绘前景；其余情况空转不画
        let lastTime = 0;
        const FRAME_INTERVAL = 1000 / FPS;

        function animate(currentTime) {
            requestAnimationFrame(animate);

            const appInst = getApp();
            const canvas = appInst && appInst.canvas;

            // 兜底重挂放在最前面：不依赖连线数/可见性，被别的扩展覆盖后每帧检测并重新包裹
            if (canvas && (!canvas.drawConnections || !canvas.drawConnections._moranLinkRouter)) ensureHook();

            const visible =
                isEnabled() &&
                canvas &&
                canvas.show_links !== false &&
                canvas.links_render_mode !== -1;
            if (!visible) return;

            const graph = canvas.graph || (appInst && appInst.graph);
            if (!graph || !graph.links) return;
            if (!Object.keys(graph.links).length) return;

            // 只有选中节点关联的线需要流动；未选中时连线静止，不主动重绘，避免空转耗电
            if (selectedNodeIds(canvas).size === 0) return;

            if (currentTime - lastTime >= FRAME_INTERVAL) {
                // 连线画在背景层(bgcanvas)：setDirty(前景节点脏, 背景连线脏)，故第二参必须为 true
                canvas.setDirty(false, true);
                lastTime = currentTime;
            }
        }
        requestAnimationFrame(animate);
    },
});
