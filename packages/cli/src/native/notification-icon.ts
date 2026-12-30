/**
 * The Android notification icon and colour from `notifications` in `wefter.config.json`. Android draws only an
 * icon's shape, filled with one colour, so the source is turned into a white shape for every screen density.
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import type { NotificationsConfig } from "../config/wefter-config-schema.js";

/** The drawable and colour the notification plugins use. */
export const NOTIFICATION_ICON_NAME = "wefter_notification_icon";
export const NOTIFICATION_COLOR_NAME = "wefter_notification_color";

/** Icon size for each screen density (24 dp). */
const DENSITIES: Record<string, number> = { mdpi: 24, hdpi: 36, xhdpi: 48, xxhdpi: 72, xxxhdpi: 96 };

/** Android's own neutral grey, used without `notifications.color`. */
const DEFAULT_COLOR = "#607D8B";

/** A plain bell, for apps without an icon of their own. */
const DEFAULT_ICON_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M12,22c1.1,0 2,-0.9 2,-2h-4c0,1.1 0.9,2 2,2zM18,16v-5c0,-3.07 -1.64,-5.64 -4.5,-6.32V4c0,-0.83 -0.67,-1.5 -1.5,-1.5s-1.5,0.67 -1.5,1.5v0.68C7.63,5.36 6,7.92 6,11v5l-2,2v1h16v-1l-2,-2z" />
</vector>
`;

/** Android permissions `notifications` asks for. */
export function notificationPermissions(config: NotificationsConfig | undefined): string[] {
  return config?.exactAlarms ? ["android.permission.SCHEDULE_EXACT_ALARM"] : [];
}

/**
 * Whether an image can be a notification icon: some of it must be transparent, or Android shows a filled
 * square.
 */
export async function hasTransparency(source: string): Promise<boolean> {
  return !(await sharp(source).stats()).isOpaque;
}

/**
 * Writes the notification icon and colour into `resDir`: the app's own, or a bell when it has none. Does
 * nothing for an app that neither shows notifications (`used`) nor configures them.
 *
 * @returns Warnings: no icon is set, or the image has no transparent parts.
 * @throws {Error} When the icon file doesn't exist.
 */
export async function generateNotificationIcon(
  projectDir: string,
  config: NotificationsConfig | undefined,
  resDir: string,
  used: boolean,
): Promise<string[]> {
  if (!used && !config) return [];
  const warnings: string[] = [];
  const defaultIcon = join(resDir, "drawable", `${NOTIFICATION_ICON_NAME}.xml`);
  const iconFor = (density: string) => join(resDir, `drawable-${density}`, `${NOTIFICATION_ICON_NAME}.png`);

  if (config?.icon) {
    const source = resolve(projectDir, config.icon);
    if (!existsSync(source)) {
      throw new Error(`wefter.config.json's "notifications.icon" points to ${config.icon}, which doesn't exist.`);
    }
    if (!(await hasTransparency(source))) {
      warnings.push(
        `"notifications.icon" (${config.icon}) has no transparent background, so Android shows a filled square. ` +
          `Use a PNG or SVG with only the shape on a transparent background.`,
      );
    }
    rmSync(defaultIcon, { force: true });
    for (const [density, size] of Object.entries(DENSITIES)) {
      mkdirSync(join(resDir, `drawable-${density}`), { recursive: true });
      const alpha = await sharp(source, { density: 300 })
        .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .ensureAlpha()
        .extractChannel(3)
        .toBuffer();
      await sharp({ create: { width: size, height: size, channels: 3, background: "#FFFFFF" } })
        .joinChannel(alpha)
        .png()
        .toFile(iconFor(density));
    }
  } else {
    for (const density of Object.keys(DENSITIES)) rmSync(iconFor(density), { force: true });
    mkdirSync(join(resDir, "drawable"), { recursive: true });
    writeFileSync(defaultIcon, DEFAULT_ICON_XML);
    warnings.push(
      `"notifications.icon" isn't set in wefter.config.json, so Android notifications show a plain bell. Set it to ` +
        `a PNG or SVG of your icon's shape on a transparent background.`,
    );
  }

  mkdirSync(join(resDir, "values"), { recursive: true });
  writeFileSync(
    join(resDir, "values", "wefter_notification.xml"),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n` +
      `    <color name="${NOTIFICATION_COLOR_NAME}">${config?.color ?? DEFAULT_COLOR}</color>\n</resources>\n`,
  );
  return warnings;
}
