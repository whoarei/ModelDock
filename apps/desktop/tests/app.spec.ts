import { test, expect } from "@playwright/test";
import { runTool } from "../scripts/test-process.mjs";
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
const root = path.resolve(import.meta.dirname, "../../..");
const fixtures = path.join(root, "test-results/browser-fixtures");

test("switching away from a slow node does not block local state or show stale errors", async ({
  page,
  request,
}) => {
  const added = await (
    await request.post("/api", {
      data: {
        command: "add_node",
        args: {
          name: "Slow node test",
          host: "127.0.0.1",
          user: "tester",
          port: 65530,
        },
      },
    })
  ).json();
  expect(added.ok).toBeTruthy();
  const nodeId = added.data.id;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let pending = false;
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.command === "state" && body.args.node_id === nodeId) {
      pending = true;
      await gate;
      await route.fulfill({
        json: { ok: false, error: { message: "旧节点请求已过期" } },
      });
    } else await route.continue();
  });
  try {
    await page.goto("/");
    await expect(page.locator(".connecting")).toHaveCount(0);
    await page
      .getByRole("combobox", { name: "运行节点", exact: true })
      .selectOption(nodeId);
    await expect.poll(() => pending).toBeTruthy();
    await page
      .getByRole("combobox", { name: "运行节点", exact: true })
      .selectOption("local");
    await expect(page.locator(".connecting")).toHaveCount(0, { timeout: 2000 });
    release();
    await page.waitForTimeout(200);
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    release();
    await request.post("/api", {
      data: { command: "remove_node", args: { id: nodeId } },
    });
  }
});

test("a directory scrolls virtually before any inference", async ({
  page,
}, testInfo) => {
  const directory = testInfo.outputPath("images");
  mkdirSync(directory, { recursive: true });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  for (let i = 0; i < 51; i++)
    writeFileSync(path.join(directory, i + ".png"), png);
  writeFileSync(path.join(directory, "notes.txt"), "not an image");
  let submissions = 0;
  page.on("request", (req) => {
    if (
      req.url().endsWith("/api") &&
      req.method() === "POST" &&
      req.postDataJSON().command === "start_task"
    )
      submissions++;
  });
  await page.goto("/");
  await expect(page.locator(".connecting")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "图片", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /^(单图|批量)$/ })).toHaveCount(
    0,
  );
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "选择图片目录" }).click();
  await (await chooser).setFiles(directory);
  const grid = page.locator(".image-grid");
  await expect(grid.locator("img").first()).toBeVisible();
  await expect(page.locator(".upload-zone")).toContainText("已选择 51 张图片");
  await expect(page.locator(".count-pill").last()).toHaveText("51");
  expect(await grid.locator(".image-tile").count()).toBeLessThan(51);
  const firstName = await grid
    .locator(".image-tile strong")
    .first()
    .innerText();
  await grid.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(grid.getByText(firstName, { exact: true })).toHaveCount(0);
  await expect(grid.locator("img").last()).toBeVisible();
  await page.getByLabel("搜索图片").fill("32.png");
  await expect(page.locator(".image-tile")).toHaveText(["32.png未推理"]);
  await page.getByLabel("搜索图片").fill("");
  await page.getByLabel("移除图片").first().click();
  await expect(page.locator(".result-table-panel .count-pill")).toHaveText(
    "50",
  );
  await expect(page.getByRole("button", { name: "下一页" })).toHaveCount(0);
  expect(submissions).toBe(0);
});

test("real ONNX workflow: environments, import, predictions, charts, filtering and exports", async ({
  page,
}, testInfo) => {
  const suffix = Date.now().toString(36);
  const colorName = "颜色分类 · 集成测试 " + suffix;
  const detectionName = "检测协议 · 集成测试 " + suffix;
  runTool("uv", [
    "run",
    "--project",
    root,
    "python",
    path.join(root, "scripts/create_fixtures.py"),
    fixtures,
  ]);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "模型测试工作台" }),
  ).toBeVisible();
  await expect(page.locator(".connecting")).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("workbench-initial.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "插件管理", exact: true }).click();
  for (const name of ["EfficientNet 分类", "YOLO 目标检测"]) {
    const card = page.locator(".plugin-card").filter({ hasText: name });
    if (
      await card
        .getByRole("button", { name: "准备运行环境", exact: true })
        .count()
    )
      await card
        .getByRole("button", { name: "准备运行环境", exact: true })
        .click();
    await expect(card.getByText("已就绪", { exact: true })).toBeVisible({
      timeout: 240000,
    });
  }
  async function addModel(
    name: string,
    plugin: string,
    weight: string,
    labels: string,
  ) {
    await page.getByRole("button", { name: "模型管理", exact: true }).click();
    await page
      .getByRole("button", { name: "导入模型", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: "导入模型" });
    await dialog.getByLabel("模型插件").selectOption(plugin);
    await dialog.getByLabel("实例名称").fill(name);
    if (plugin === "yolo") {
      const selector = dialog.getByLabel("支持模型");
      await expect(selector.locator("option")).toHaveCount(2);
      await dialog
        .getByLabel("权重文件", { exact: true })
        .fill(path.join(fixtures, "end-to-end.onnx"));
      await expect(selector).toHaveValue("end_to_end");
      await expect(dialog.getByText(/内置类别 · 行人、汽车/)).toBeVisible();
      await expect(dialog.getByText(/480 × 320/)).toBeVisible();
      await expect(dialog.getByText("NMS IoU 阈值")).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath("weight-recognition.png"),
      });
    }
    for (const [button, file] of [
      ["选择权重文件", weight],
      ["选择类别文件", labels],
    ]) {
      const chooser = page.waitForEvent("filechooser");
      await dialog.getByRole("button", { name: button, exact: true }).click();
      await (await chooser).setFiles(path.join(fixtures, file));
    }
    if (plugin === "efficientnet")
      await dialog.getByLabel("Top-K 类别数").fill("2");
    else {
      await expect(dialog.getByText(/已识别为通用检测/)).toBeVisible();
      await expect(dialog.getByText(/640 × 640/)).toBeVisible();
    }
    await dialog
      .getByRole("button", { name: "验证并导入", exact: true })
      .click();
    await expect(dialog).toBeHidden({ timeout: 120000 });
    const card = page.locator(".model-card").filter({ hasText: name });
    await expect(card.getByText("已就绪", { exact: true })).toBeVisible();
    await card.getByRole("button", { name: "开始测试" }).click();
  }
  await addModel(
    colorName,
    "efficientnet",
    "color-classifier.onnx",
    "classification-labels.txt",
  );
  let chooser = page.waitForEvent("filechooser");
  await page.locator(".upload-zone").click();
  await (
    await chooser
  ).setFiles(
    ["red.png", "blue.png", "broken.jpg"].map((n) => path.join(fixtures, n)),
  );
  const tiles = page.locator(".image-tile");
  await expect(page.locator(".upload-zone")).toContainText("批量测试");
  await expect(page.getByRole("heading", { name: "图片列表" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "样本结果" })).toHaveCount(0);
  await expect(tiles).toHaveCount(3);
  await expect(tiles.filter({ hasText: "未推理" })).toHaveCount(3);
  await expect(tiles.locator("img")).toHaveCount(2);
  await expect(tiles.first().locator("img")).toHaveJSProperty(
    "naturalWidth",
    256,
  );
  const starts: string[][] = [];
  page.on("request", (req) => {
    if (!req.url().endsWith("/api") || req.method() !== "POST") return;
    const { command, args } = req.postDataJSON();
    if (command === "start_task" && args.mode === "single")
      starts.push(args.paths.map((file: string) => path.basename(file)));
  });
  const red = tiles.filter({ hasText: "red.png" });
  const blue = tiles.filter({ hasText: "blue.png" });
  await red.dblclick();
  await blue.click();
  const selected = page.locator(".image-filename");
  await expect(selected).toContainText("blue.png");
  await expect(red.locator(".tile-caption")).toContainText("red");
  await expect(blue.locator(".tile-caption")).toContainText("blue");
  await expect(selected).toContainText("blue.png");
  await page.getByLabel("搜索图片").fill("red.png");
  await expect(tiles).toHaveCount(1);
  await red.click();
  await expect(selected).toContainText("red.png");
  await expect(page.locator(".prediction-items strong").first()).toHaveText(
    "red",
  );
  await page.getByLabel("搜索图片").fill("");
  await expect(tiles).toHaveCount(3);
  await expect(selected).toContainText("red.png");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("batch-preview.png"),
    fullPage: true,
  });
  expect(starts).toEqual([["red.png"], ["blue.png"]]);
  await page.getByLabel("Top-K 类别数").fill("1");
  await expect(tiles.filter({ hasText: "未推理" })).toHaveCount(3);
  await expect(page.locator(".prediction-items")).toHaveCount(0);
  await page.getByLabel("Top-K 类别数").fill("2");
  const annotations = path.join(fixtures, "truth.csv");
  writeFileSync(
    annotations,
    "filename,class_id\nred.png,0\nblue.png,1\nbroken.jpg,0\n",
  );
  const csvChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "选择本机标注 CSV" }).click();
  await (await csvChooser).setFiles(annotations);
  await expect(page.getByRole("button", { name: "truth.csv" })).toBeVisible();
  await page.getByRole("button", { name: "开始测试", exact: true }).click();
  await expect(page.getByText("部分失败", { exact: true })).toBeVisible();
  await expect(tiles).toHaveCount(3);
  await page.getByLabel("结果状态").selectOption("failed");
  await expect(tiles).toHaveCount(1);
  await tiles.first().click();
  await expect(page.getByText("这张图片未完成测试")).toBeVisible();
  await page.getByLabel("结果状态").selectOption("all");
  await blue.click();
  await expect(selected).toContainText("blue.png");
  expect(starts).toHaveLength(2);
  await expect(
    page.locator(".prediction-items").getByText("blue", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".image-stage img")).toHaveJSProperty(
    "complete",
    true,
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("classification-results.png"),
    fullPage: true,
  });
  const csv = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV", exact: true }).click();
  expect((await csv).suggestedFilename()).toMatch(/\.csv$/);
  await page.getByRole("button", { name: "性能分析", exact: true }).click();
  await expect(page.getByText("耗时分布", { exact: true })).toBeVisible();
  await expect(page.getByText(/已评估 2 \/ 3/)).toBeVisible();
  await expect(page.locator(".two-charts .chart")).toHaveCount(2);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("performance.png"),
    fullPage: true,
  });
  await page.getByLabel("移除图片").last().click();
  await expect(page.locator(".upload-zone")).toContainText("已选择 2 张图片");
  await expect(
    page.getByRole("button", { name: "选择本机标注 CSV" }),
  ).toBeVisible();
  await page.getByLabel("移除图片").last().click();
  await expect(page.locator(".upload-zone")).toContainText("单图测试");
  await expect(page.getByRole("heading", { name: "样本结果" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "选择本机标注 CSV" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "性能", exact: true }).click();
  await page.getByText("高级测试设置").click();
  await expect(page.getByLabel("预热次数")).toBeVisible();
  await page.getByRole("button", { name: "图片", exact: true }).click();
  await expect(page.getByLabel("预热次数")).toHaveCount(0);
  await expect(page.locator(".upload-zone")).toContainText("单图测试");
  await page.getByLabel("移除图片").click();
  await expect(
    page.getByRole("button", { name: "开始测试", exact: true }),
  ).toBeDisabled();
  await addModel(
    detectionName,
    "yolo",
    "detection-fixture.onnx",
    "detection-labels.txt",
  );
  chooser = page.waitForEvent("filechooser");
  await page.locator(".upload-zone").click();
  await (await chooser).setFiles(path.join(fixtures, "red.png"));
  await expect(page.locator(".upload-zone")).toContainText("已选择 1 张图片");
  await page.getByRole("button", { name: "开始测试", exact: true }).click();
  await expect(page.getByText("已完成", { exact: true })).toBeVisible();
  await expect(page.locator('svg[aria-label="检测框"] > g')).toHaveCount(2);
  await page.getByRole("button", { name: "放大", exact: true }).click();
  await expect(page.locator(".viewer-tools")).toContainText("125%");
  await page.getByRole("button", { name: "适应窗口", exact: true }).click();
  await page.getByLabel("类别筛选").selectOption("1");
  await expect(page.locator('svg[aria-label="检测框"] > g')).toHaveCount(1);
  await page.getByLabel("类别筛选").selectOption("all");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("detection-results.png"),
    fullPage: true,
  });
  const image = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出结果图片", exact: true }).click();
  expect((await image).suggestedFilename()).toMatch(/\.png$/);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("mobile.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("button", { name: "模型管理", exact: true }).click();
  const original = page
    .locator(".model-card")
    .filter({ hasText: detectionName });
  const edit = page.getByRole("dialog", { name: "编辑模型实例" });
  await original.screenshot({ path: testInfo.outputPath("model-card.png") });
  await original.getByRole("button", { name: "编辑模型实例" }).click();
  await expect(edit.getByLabel("实例名称")).toHaveValue(detectionName);
  await expect(edit.getByRole("button", { name: "保存" })).toBeDisabled();
  await edit.getByLabel("实例名称").fill("临时名称");
  await edit.getByRole("button", { name: "取消" }).click();
  await original.getByRole("button", { name: "编辑模型实例" }).click();
  const newName = "自定义检测 " + suffix;
  await edit.getByLabel("实例名称").fill(newName);
  await edit.getByLabel("类别映射").selectOption("remove");
  await edit.getByRole("button", { name: "验证并保存" }).click();
  await expect(edit).toBeHidden();
  const edited = page.locator(".model-card").filter({ hasText: newName });
  await expect(edited).toContainText("2 类 · 编号");
  await edited.getByRole("button", { name: "编辑模型实例" }).click();
  await edit.getByLabel("类别映射").selectOption("local");
  await edit.screenshot({ path: testInfo.outputPath("edit-model.png") });
  const invalid = page.waitForEvent("filechooser");
  await edit.getByRole("button", { name: "选择类别文件" }).click();
  await (
    await invalid
  ).setFiles({
    name: "invalid.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("one"),
  });
  await edit.getByRole("button", { name: "验证并保存" }).click();
  await expect(edit.getByRole("alert")).toContainText("类别文件数量");
  await expect(edited).toContainText("2 类 · 编号");
  await edit
    .getByLabel("类别文件", { exact: true })
    .fill(path.join(fixtures, "detection-labels.txt"));
  await edit.getByRole("button", { name: "验证并保存" }).click();
  await expect(edit).toBeHidden();
  await expect(edited).toContainText("2 个类别");
  await edited.getByRole("button", { name: "编辑模型实例" }).click();
  await edit.getByLabel("实例名称").fill("重命名 " + suffix);
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(
    page.locator(".model-card").filter({ hasText: "重命名 " + suffix }),
  ).toContainText("2 个类别");
  await page.getByRole("button", { name: "测试记录", exact: true }).click();
  for (const name of [colorName, detectionName]) {
    const row = page
      .locator(".history-table tbody tr")
      .filter({ hasText: name })
      .filter({ hasText: name === colorName ? "批量" : "单图" });
    await expect(row).toHaveCount(1);
    await row.locator("input[type=checkbox]").check();
  }
  await page.getByRole("button", { name: /对比所选/ }).click();
  await expect(
    page.getByRole("dialog", { name: "测试结果对比" }),
  ).toBeVisible();
  await expect(
    page.getByText("检测到测试条件不同，请结合配置差异解读结果。"),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("video frames scroll, seek, infer and restore through a real batch", async ({
  page,
  request,
}, testInfo) => {
  const call = async (command: string, args: Record<string, unknown> = {}) => {
    const response = await (
      await request.post("/api", { data: { command, args } })
    ).json();
    expect(response.ok, response.error?.message).toBeTruthy();
    return response.data;
  };
  const classifier = (await call("state")).models.find(
    (model: { plugin_id: string; state: string }) =>
      model.plugin_id === "efficientnet" && model.state === "ready",
  );
  let modelId = classifier?.id;
  if (!modelId) {
    runTool("uv", [
      "run",
      "--project",
      root,
      "python",
      path.join(root, "scripts/create_fixtures.py"),
      fixtures,
    ]);
    await call("install_plugin", {
      plugin_id: "efficientnet",
      profile_id: "onnx-cpu",
    });
    await expect
      .poll(
        async () =>
          (await call("state")).installations.find(
            (i: { id: string }) => i.id === "efficientnet",
          )?.state,
        { timeout: 240000 },
      )
      .toBe("ready");
    modelId = (
      await call("create_model", {
        plugin_id: "efficientnet",
        model_id: "efficientnet_b0",
        name: "视频分类",
        weight_path: path.join(fixtures, "color-classifier.onnx"),
        parameters: { top_k: 2 },
      })
    ).id;
  }
  const clip = testInfo.outputPath("视频.mp4");
  mkdirSync(path.dirname(clip), { recursive: true });
  runTool("ffmpeg", [
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=320x180:rate=10:duration=8",
    "-c:v",
    "mpeg4",
    "-y",
    clip,
  ]);
  await page.goto("/");
  await expect(page.locator(".connecting")).toHaveCount(0);
  const model = page.getByLabel("模型实例", { exact: true });
  await model.selectOption(modelId);
  await page.getByRole("button", { name: "视频", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /选择视频文件/ }).click();
  await (await chooser).setFiles(clip);
  await expect(page.locator(".video-info")).toContainText("已选 8 帧");
  await page.getByLabel("抽帧方式").selectOption("all");
  await expect(page.locator(".video-info")).toContainText("已选 80 帧");
  const grid = page.locator(".image-grid");
  await expect(grid.locator("img").first()).toHaveJSProperty(
    "naturalWidth",
    256,
  );
  expect(await grid.locator("button").count()).toBeLessThan(40);
  const seek = page.getByLabel("跳转时间");
  await seek.fill("00:06.5");
  await seek.press("Enter");
  await expect(page.locator(".image-filename")).toContainText("00:06.500");
  await expect(page.locator(".prediction-items strong").first()).toBeVisible();
  await grid.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(grid.locator(".image-tile").first()).toContainText("00:00.000");
  await expect(page.locator(".image-filename")).toContainText("00:06.500");
  await page.getByRole("button", { name: "定位当前图片" }).click();
  await expect(grid.locator('[aria-pressed="true"]')).toContainText(
    "00:06.500",
  );
  await grid.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".image-filename")).toContainText("00:06.600");
  await expect(
    grid.locator('[aria-pressed="true"] .tile-caption'),
  ).toContainText("ms");
  await page.getByRole("button", { name: "开始测试", exact: true }).click();
  await expect(page.locator(".task-actions")).toContainText("已完成", {
    timeout: 90000,
  });
  await seek.fill("6.5");
  await seek.press("Enter");
  await expect(grid.locator('[aria-pressed="true"]')).toContainText("已复用");
  await expect(page.locator(".image-filename")).toContainText("00:06.500");
  await expect(page.locator(".image-stage img")).toHaveJSProperty(
    "naturalWidth",
    320,
  );
  await expect(page.getByRole("button", { name: "下一页" })).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("video-gallery.png"),
    fullPage: true,
  });
  await grid.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(grid.locator(".image-tile").first()).toContainText("00:00.000");
  await expect(page.locator(".image-filename")).toContainText("00:06.500");
  await page.getByRole("button", { name: "测试记录", exact: true }).click();
  await page
    .locator(".history-table tbody tr")
    .first()
    .getByRole("button", { name: "查看" })
    .click();
  await expect(grid.locator(".image-tile").first()).toContainText("00:00.000");
  await expect(page.locator(".image-stage img")).toHaveJSProperty(
    "naturalWidth",
    320,
  );
});

test("remote inputs reset on node changes, terminal pages stop polling", async ({
  page,
}) => {
  const calls: number[] = [];
  await page.route("**/api", async (route) => {
    const { command, args } = route.request().postDataJSON();
    const task = {
      id: "1".repeat(32),
      model_name: "Done",
      created_at: 100,
      state: "SUCCEEDED",
      completed: 51,
      total: 51,
      failed: 0,
    };
    const nodes = [
      { id: "local", kind: "local", name: "本机" },
      { id: "ssh", kind: "ssh", name: "测试机" },
    ];
    if (command === "state")
      return route.fulfill({
        json: {
          ok: true,
          data: {
            node: { id: args.node_id, platform: "windows-x86_64" },
            nodes,
            plugins: [
              {
                id: "test",
                digest: "test",
                manifest: { models: [{ id: "demo" }], runtime_profiles: [] },
              },
            ],
            installations: [
              {
                id: "test",
                state: "ready",
                plugin_digest: "test",
                fingerprint: "env",
              },
            ],
            models: [
              {
                id: "model",
                name: "Demo",
                state: "ready",
                model_id: "demo",
                plugin_id: "test",
                plugin_digest: "test",
                validation_fingerprint: "env",
              },
            ],
            tasks: [task],
          },
        },
      });
    if (command === "list_images" && args.node_id === "ssh") {
      if (args.paths[0] === "/missing")
        return route.fulfill({
          json: { ok: false, error: { message: "目录不存在" } },
        });
      const names =
        args.paths[0] === "/data/images" ? ["a.png", "b.jpg"] : ["a.png"];
      return route.fulfill({
        json: {
          ok: true,
          data: names.map((filename) => ({
            path: "/data/images/" + filename,
            filename,
          })),
        },
      });
    }
    if (command === "thumbnails")
      return route.fulfill({
        json: { ok: true, data: args.paths.map(() => null) },
      });
    if (command === "task_detail") {
      calls.push(args.offset);
      return route.fulfill({
        json: { ok: true, data: { ...task, matched: 51, results: [] } },
      });
    }
    return route.abort();
  });
  await page.goto("/");
  const node = page.getByRole("combobox", { name: "运行节点", exact: true });
  await node.selectOption("ssh");
  await page.getByLabel("输入来源").selectOption("remote");
  const paths = page.getByPlaceholder("/data/images");
  const run = page.getByRole("button", { name: "开始测试", exact: true });
  await paths.fill("/data/images");
  await expect(page.getByText("批量测试 · 共 2 张图片")).toBeVisible();
  await expect(run).toBeEnabled();
  await paths.fill("/data/images/a.png\n/data/images/a.png");
  await expect(run).toBeDisabled();
  await expect(page.getByText("单图测试 · 共 1 张图片")).toBeVisible();
  await expect(run).toBeEnabled();
  await paths.fill("/missing");
  await expect(page.getByRole("alert")).toContainText("目录不存在");
  await expect(run).toBeDisabled();
  await node.selectOption("local");
  await expect(page.locator(".upload-zone")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "测试记录", exact: true }).click();
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await page.getByRole("button", { name: "下一页" }).click();
  await expect.poll(() => calls.length).toBe(2);
  await page.waitForTimeout(1450);
  expect(calls).toEqual([0, 50]);
});

test("ambiguous SSH retries query the original task ID before resubmitting", async ({
  page,
}) => {
  const ids: string[] = [];
  const task = {
    id: "b".repeat(32),
    model_name: "Source",
    created_at: 100,
    state: "SUCCEEDED",
    completed: 1,
    total: 1,
    failed: 0,
  };
  await page.route("**/api", async (route) => {
    const { command, args } = route.request().postDataJSON();
    if (command === "state") {
      return route.fulfill({
        json: {
          ok: true,
          data: {
            node: { id: args.node_id, platform: "linux-x86_64" },
            nodes: [
              { id: "local", kind: "local", name: "本机" },
              { id: "ssh", kind: "ssh", name: "测试机" },
            ],
            plugins: [],
            installations: [],
            models: [],
            tasks: [task],
          },
        },
      });
    }
    if (command === "retry_task") {
      ids.push(args.new_task_id);
      return route.abort();
    }
    if (command === "task_detail" && args.task_id === ids[0]) {
      return route.fulfill({
        json: {
          ok: true,
          data: { ...task, id: ids[0], results: [], matched: 0 },
        },
      });
    }
    return route.abort();
  });
  await page.goto("/");
  await page
    .getByRole("combobox", { name: "运行节点", exact: true })
    .selectOption("ssh");
  await page.getByRole("button", { name: "测试记录", exact: true }).click();
  const retry = page.locator(".retry-button");
  await retry.click();
  await expect.poll(() => ids.length).toBe(1);
  await retry.click();
  await expect(page.getByText("已完成", { exact: true })).toBeVisible();
  await expect(page.locator(".workbench-results")).toBeVisible();
  expect(ids).toHaveLength(1);
  expect(ids[0]).toMatch(/^[a-f0-9]{32}$/);
});

test("rapid scrolling over 18,000 frames only requests the settled viewport", async ({
  page,
}) => {
  const windows: string[][] = [];
  await page.route("**/api", async (route) => {
    const { command, args } = route.request().postDataJSON();
    if (command === "video_info")
      return route.fulfill({
        json: {
          ok: true,
          data: {
            name: "large.mp4",
            width: 1920,
            height: 1080,
            duration_us: 600000000,
            total: 18000,
            fps: 30,
            sha256: "mock",
            options: args.video,
            frames: Array.from({ length: 18000 }, (_, i) => [
              i,
              Math.round((i * 1e6) / 30),
            ]),
          },
        },
      });
    if (command === "video_thumbnails") {
      windows.push(args.sample_ids);
      return route.fulfill({
        json: { ok: true, data: args.sample_ids.map(() => null) },
      });
    }
    return route.continue();
  });
  await page.goto("/");
  await expect(page.locator(".connecting")).toHaveCount(0);
  await page.getByRole("button", { name: "视频", exact: true }).click();
  await page.getByLabel("抽帧方式").selectOption("all");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /选择视频文件/ }).click();
  await (
    await chooser
  ).setFiles({
    name: "large.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from("stub"),
  });
  await expect.poll(() => windows.length).toBe(1);
  const grid = page.locator(".image-grid");
  const before = await grid.locator(".image-tile").count();
  expect(before).toBeLessThanOrEqual(50);
  await grid.evaluate(async (el) => {
    for (const value of [0.3, 0.45, 0.65, 0.85, 1]) {
      el.scrollTop = el.scrollHeight * value;
      await new Promise(requestAnimationFrame);
    }
  });
  await expect(grid.locator(".image-tile").last()).toContainText("09:59.967");
  await expect.poll(() => windows.length).toBe(2);
  expect(windows[1].at(-1)).toBe("017999");
  expect(windows[1].length).toBeLessThanOrEqual(50);
  await grid.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(grid.locator(".image-tile").first()).toContainText("00:00.000");
  await page.waitForTimeout(250);
  expect(windows).toHaveLength(2);
  await grid.dispatchEvent("wheel", { ctrlKey: true, deltaY: -120 });
  await expect
    .poll(() => grid.locator(".image-tile").count())
    .toBeLessThanOrEqual(before);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
});
