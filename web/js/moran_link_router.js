import { app } from "/scripts/app.js";

app.registerExtension({
    name: "Moran.LinkRouter",
    async setup() {
        try {
            app.ui.settings.addSetting({
                id: "Moran.LinkRouter.Enable",
                category: ["墨染", "连线特效"],
                name: "启用赛博能量光轨连线",
                type: "boolean",
                defaultValue: true,
                onChange: (value) => {
                    if (app.canvas) app.canvas.setDirty(true, true);
                }
            });
        } catch (e) {}

        const patchCanvas = () => {
            const LGraphCanvas = window.LiteGraph?.LGraphCanvas;
            if (!LGraphCanvas) {
                setTimeout(patchCanvas, 500);
                return;
            }
            if (LGraphCanvas.prototype._moranPatched) return;
            LGraphCanvas.prototype._moranPatched = true;

            const originalDrawConnections = LGraphCanvas.prototype.drawConnections;

            LGraphCanvas.prototype.drawConnections = function (ctx) {
                if (app.ui.settings.getSettingValue("Moran.LinkRouter.Enable") === false) {
                    return originalDrawConnections.apply(this, arguments);
                }

                if (this.show_links === false || 
                    app.canvas?.show_links === false || 
                    this.links_render_mode === -1) {
                    return; 
                }

                try {
                    const graph = this.graph;
                    if (!graph || !graph.links) return;
                    const time = performance.now() / 1000;
                    
                    // 保存环境
                    ctx.save();

                    for (let link_id in graph.links) {
                        const link = graph.links[link_id];
                        if (!link) continue;

                        if (this.connecting_node && link.origin_id === this.connecting_node.id) continue;

                        const originNode = graph.getNodeById(link.origin_id);
                        const targetNode = graph.getNodeById(link.target_id);
                        if (!originNode || !targetNode) continue;

                        const startPos = originNode.getConnectionPos(false, link.origin_slot);
                        const endPos = targetNode.getConnectionPos(true, link.target_slot);

                        const x1 = startPos[0], y1 = startPos[1];
                        const x2 = endPos[0], y2 = endPos[1];
                        
                        const dirX = x2 > x1 ? 1 : -1;
                        const dirY = y2 > y1 ? 1 : -1;

                        // 【核心优化 1】：车道错峰，且保留大圆角
                        let midX = x1 + (x2 - x1) * 0.5;
                        midX += (link.target_slot || 0) * 16 * dirX; 
                        
                        if (dirX > 0) {
                            midX = Math.min(midX, x2 - 40);
                            midX = Math.max(midX, x1 + 40);
                        } else {
                            midX = Math.max(midX, x2 + 40);
                            midX = Math.min(midX, x1 - 40);
                        }

                        // 让拐角变得极其平滑，不再是死板的直角
                        const r = 25; 
                        
                        ctx.beginPath();
                        ctx.moveTo(x1, y1);

                        if (Math.abs(y1 - y2) > r * 2 && Math.abs(x1 - x2) > r * 2) {
                            ctx.lineTo(midX - dirX * r, y1);
                            ctx.arcTo(midX, y1, midX, y1 + dirY * r, r); // 圆滑过渡
                            ctx.lineTo(midX, y2 - dirY * r);
                            ctx.arcTo(midX, y2, midX + dirX * r, y2, r); // 圆滑过渡
                            ctx.lineTo(x2, y2);
                        } else {
                            ctx.lineTo(midX, y1);
                            ctx.lineTo(midX, y2);
                            ctx.lineTo(x2, y2);
                        }

                        // 获取颜色
                        let lineColor = "#3b82f6"; 
                        if (link.type === "CONDITIONING") lineColor = "#eab308";
                        else if (link.type === "MODEL") lineColor = "#a855f7";
                        else if (link.type === "LATENT") lineColor = "#ec4899";
                        else if (link.type === "CLIP") lineColor = "#22c55e";
                        else if (link.type === "VAE") lineColor = "#ef4444";

                        // 【核心优化 2】：赛博霓虹发光底层
                        ctx.save();
                        ctx.shadowColor = lineColor;
                        ctx.shadowBlur = 12; // 霓虹外发光
                        ctx.lineWidth = 4;
                        ctx.strokeStyle = lineColor;
                        ctx.globalAlpha = 0.4;
                        ctx.setLineDash([]);
                        ctx.stroke();
                        ctx.restore();

                        // 【核心优化 3】：能量光纤内层
                        ctx.lineWidth = 2;
                        ctx.strokeStyle = lineColor;
                        ctx.globalAlpha = 0.8;
                        ctx.stroke();

                        // 【核心优化 4】：高速纯白能量流
                        ctx.lineWidth = 2.5;
                        ctx.strokeStyle = "#ffffff"; // 纯白高光
                        ctx.globalAlpha = 0.9;
                        // 长光柱 + 长间隔，像飞船引擎一样
                        ctx.setLineDash([30, 180]); 
                        ctx.lineDashOffset = -time * 300; 
                        ctx.stroke();
                    }
                    ctx.restore();
                } catch (e) {
                    originalDrawConnections.apply(this, arguments);
                }
            };
        };

        patchCanvas();

        let lastTime = 0;
        const FPS_LIMIT = 60; // 提高到60帧，流线更丝滑
        const FRAME_INTERVAL = 1000 / FPS_LIMIT;

        function animate(currentTime) {
            requestAnimationFrame(animate);
            if (app.ui.settings.getSettingValue("Moran.LinkRouter.Enable") !== false && 
                app.canvas && 
                app.canvas.show_links !== false &&
                app.canvas.links_render_mode !== -1) { 
                
                if (currentTime - lastTime >= FRAME_INTERVAL) {
                    app.canvas.setDirty(true, false); 
                    lastTime = currentTime;
                }
            }
        }
        requestAnimationFrame(animate);
    }
});