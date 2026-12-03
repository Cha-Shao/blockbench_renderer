# Blockbench Renderer

![渲染作品](./docs/showcase4.png)

**为 Blockbench 添加内置的 WebGPU 光线追踪渲染器。**

![体积光效果](./docs/showcase3.png)
![陶瓷与金属材质](./docs/shwocase1.png)
![场景渲染](./docs/showcase2.png)

## 安装

适用于 Blockbench 桌面版 5.x，需要支持 WebGPU 的显卡及驱动。

在 [Releases](../../releases) 下载 `blockbench_renderer.js`，在 BB「文件 → 插件 → 从文件加载」中选择该文件即可。插件支持离线使用，无需安装 Blender 或其他依赖。

## 材质

![PBR 绘画面板](./docs/htu3.png)

在绘画模式下选择基础颜色贴图，调整颜色面板下方的金属度、粗糙度和自发光（0–1）。

- 开启「随颜色笔画写入 PBR」可同步绘制材质贴图。
- 「应用到整张材质」可批量填充当前材质属性。
- 「保存 PBR 贴图」可将材质贴图保存为 PNG。

贴图使用 `_metallic.png`、`_roughness.png` 和 `_brightness.png` 后缀，与基础颜色贴图保持相同尺寸及纹理组。基础颜色的 Alpha 控制透明度，自发光颜色取自基础颜色。

## 光源

![添加光源](./docs/howtouse1.png)

在编辑模式的大纲「添加 → 添加光源」中创建点光、聚光、面光或太阳光。

选中光源后即可调整颜色、功率、位置和方向。面光的宽高通过尺寸工具调整；聚光灯可拖动瞄准点和光锥控制点。没有添加光源时，渲染使用默认摄影棚光照。

在大纲「添加 → 雾气盒」创建体积雾，调整尺寸、位置、旋转和密度即可渲染体积光。密度为 0 时关闭效果。


## 渲染

在主视图区选择「显示模式 → 渲染预览」，即可在编辑模型时实时预览 PBR 材质和灯光。

![渲染预览](./docs/howtouse0.png)

点击工具菜单中的「渲染」、模式栏的「渲染」或按 F12，进入光线追踪渲染。

![渲染入口](./docs/howtouse2.png)

- **渲染：** 采样次数可选 20 / 50 / 100 / 200 / 500，默认 50；默认开启 OIDN 降噪。
- **输出：** 分别设置宽、高（64–8192 像素）。
- **摄像机：** 选择透视或正交投影；透视模式可开启景深、调整焦距、光圈和对焦距离。对焦峰值用红色边缘标记清晰区域，不会出现在导出图片中。
- **环境：** 调整环境光亮度、颜色和透明背景。

左键旋转视角，右键平移，滚轮缩放。等待采样和降噪完成后，点击「导出 PNG」。

## 计划

- [x] WebGPU 光线追踪
- [x] WebGPU 体积雾
- [x] 发光网格重要性采样
- [ ] 像素级自适应采样

## 开发

```sh
npm ci
npm run build
```

构建产物：`dist/blockbench_renderer.js`。

渲染引擎基于 [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer)，使用 OIDN HDR 降噪。第三方许可见 [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt)。
