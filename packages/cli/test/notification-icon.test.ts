import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { WefterConfigSchema } from "../src/config/wefter-config-schema.js";
import { generateNotificationIcon, notificationPermissions } from "../src/native/notification-icon.js";

let dir: string;
let res: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wefter-notification-icon-"));
  res = join(dir, "res");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const config = (notifications: Record<string, unknown>) => WefterConfigSchema.parse({ notifications }).notifications;
const icon = (density: string) => join(res, `drawable-${density}/wefter_notification_icon.png`);
const bell = () => join(res, "drawable/wefter_notification_icon.xml");

/** A red circle on a transparent background. */
async function writeCircle(): Promise<void> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><circle cx="48" cy="48" r="30" fill="red"/></svg>`;
  await sharp(Buffer.from(svg)).png().toFile(join(dir, "icon.png"));
}

describe("generateNotificationIcon", () => {
  it("turns the icon into a white shape for every density", async () => {
    await writeCircle();
    const warnings = await generateNotificationIcon(dir, config({ icon: "icon.png", color: "#3366FF" }), res, true);

    expect(warnings).toEqual([]);
    for (const [density, size] of Object.entries({ mdpi: 24, hdpi: 36, xhdpi: 48, xxhdpi: 72, xxxhdpi: 96 })) {
      const { data, info } = await sharp(icon(density)).raw().toBuffer({ resolveWithObject: true });
      expect([info.width, info.height, info.channels]).toEqual([size, size, 4]);
      const middle = (Math.floor(size / 2) * size + Math.floor(size / 2)) * 4;
      expect([...data.subarray(middle, middle + 4)]).toEqual([255, 255, 255, 255]);
      expect(data[3]).toBe(0);
    }
    expect(readFileSync(join(res, "values/wefter_notification.xml"), "utf-8")).toContain(">#3366FF<");
    expect(existsSync(bell())).toBe(false);
  });

  it("uses a bell and warns without an icon, and replaces it once there is one", async () => {
    const [warning] = await generateNotificationIcon(dir, undefined, res, true);
    expect(warning).toContain("plain bell");
    expect(existsSync(bell())).toBe(true);

    await writeCircle();
    await generateNotificationIcon(dir, config({ icon: "icon.png" }), res, true);
    expect(existsSync(bell())).toBe(false);
    await generateNotificationIcon(dir, config({}), res, true);
    expect(existsSync(icon("mdpi"))).toBe(false);
  });

  it("warns about an icon that would be a filled square", async () => {
    await sharp({ create: { width: 96, height: 96, channels: 3, background: "#ff0000" } })
      .png()
      .toFile(join(dir, "icon.png"));
    const [warning] = await generateNotificationIcon(dir, config({ icon: "icon.png" }), res, true);
    expect(warning).toContain("filled square");
  });

  it("fails for a missing file and writes nothing when notifications aren't used", async () => {
    await expect(generateNotificationIcon(dir, config({ icon: "no.png" }), res, true)).rejects.toThrow("no.png");
    expect(await generateNotificationIcon(dir, undefined, join(dir, "other"), false)).toEqual([]);
    expect(existsSync(join(dir, "other"))).toBe(false);
  });
});

describe("notificationPermissions", () => {
  it("asks for exact alarms only when the app wants them", () => {
    expect(notificationPermissions(undefined)).toEqual([]);
    expect(notificationPermissions(config({}))).toEqual([]);
    expect(notificationPermissions(config({ exactAlarms: true }))).toEqual(["android.permission.SCHEDULE_EXACT_ALARM"]);
  });
});
