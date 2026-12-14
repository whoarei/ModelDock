import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { writeFileSync } from "node:fs";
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

test("real ONNX workflow: environments, import, predictions, charts, filtering and exports", async ({
  page,
}, testInfo) => {
  const suffix = Date.now().toString(36);
  const colorName = "颜色分类 · 集成测试 " + suffix;
  const detectionName = "检测协议 · 集成测试 " + suffix;
  execFileSync("uv", [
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
  await page.getByRole("button", { name: "批量", exact: true }).click();
  let chooser = page.waitForEvent("filechooser");
  await page.locator(".upload-zone").click();
  await (
    await chooser
  ).setFiles(
    ["red.png", "blue.png", "broken.jpg"].map((n) => path.join(fixtures, n)),
  );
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
  await expect(page.locator(".samples-scroll tbody tr")).toHaveCount(3);
  await page
    .locator(".samples-scroll tbody tr")
    .filter({ hasText: "blue.png" })
    .click();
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
  await addModel(
    detectionName,
    "yolo",
    "detection-fixture.onnx",
    "detection-labels.txt",
  );
  await page.getByRole("button", { name: "单图", exact: true }).click();
  chooser = page.waitForEvent("filechooser");
  await page.locator(".upload-zone").click();
  await (await chooser).setFiles(path.join(fixtures, "red.png"));
  // File selection starts an asynchronous upload through the development bridge.
  // Wait for the previous batch selection to be replaced before submitting.
  await expect(page.locator(".upload-zone")).toContainText("已选择 1 个输入");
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
  await page.getByRole("button", { name: "测试记录", exact: true }).click();
  for (const name of [colorName, detectionName]) {
    const row = page
      .locator(".history-table tbody tr")
      .filter({ hasText: name });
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
            plugins: [],
            installations: [],
            models: [],
            tasks: [task],
          },
        },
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
  await expect(page.getByPlaceholder("/data/images")).toBeVisible();
  await node.selectOption("local");
  await expect(page.locator(".upload-zone")).toBeVisible();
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
