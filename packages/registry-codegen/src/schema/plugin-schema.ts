/** Schema of `plugin.json`, the manifest every Wefter plugin ships next to its `package.json`. */

import { z } from "zod";

/**
 * Attributes of an intent filter's `<data>` element. Values may contain `${key}` placeholders filled from
 * `pluginConfig`, and `${applicationId}`, which Gradle fills with the build flavor's app id.
 */
const IntentFilterDataSchema = z.object({
  scheme: z.string().optional(),
  host: z.string().optional(),
  path: z.string().optional(),
  pathPrefix: z.string().optional(),
  pathPattern: z.string().optional(),
  mimeType: z.string().optional(),
});

/** An Android intent filter: one action, its categories and optional data. */
const IntentFilterSchema = z.object({
  action: z.string().min(1),
  categories: z.array(z.string()).default([]),
  data: IntentFilterDataSchema.optional(),
});

/**
 * A `<meta-data>` element inside a component (such as a `FileProvider`'s paths file) or inside
 * `<application>` (such as an SDK's API key). It has a `value` or a
 * `resource` (`@xml/…`, `@drawable/…`), never both. Both may contain `${key}` placeholders filled from
 * `pluginConfig`.
 */
export const MetaDataSchema = z
  .object({
    name: z.string().min(1),
    value: z.string().optional(),
    resource: z.string().optional(),
  })
  .refine((m) => (m.value === undefined) !== (m.resource === undefined), {
    message: 'needs exactly one of "value" or "resource"',
  });

/** The kinds of Android component a plugin can declare. */
export const MANIFEST_ENTRY_TYPES = ["activity", "service", "receiver", "provider"] as const;

/**
 * The `foregroundServiceType` values Android accepts. Since Android 14, each needs its own
 * `FOREGROUND_SERVICE_<TYPE>` permission, except `shortService`.
 */
export const FOREGROUND_SERVICE_TYPES = [
  "camera",
  "connectedDevice",
  "dataSync",
  "health",
  "location",
  "mediaPlayback",
  "mediaProcessing",
  "mediaProjection",
  "microphone",
  "phoneCall",
  "remoteMessaging",
  "shortService",
  "specialUse",
  "systemExempted",
] as const;

/** A component class in the plugin's own source: `.ClassName`, resolved against the app's namespace. */
const RELATIVE_CLASS_PATTERN = /^\.[A-Za-z_$][A-Za-z0-9_$]*$/;
/** A fully qualified class from a library, such as `androidx.core.content.FileProvider`. */
const QUALIFIED_CLASS_PATTERN = /^[a-z][A-Za-z0-9_]*(\.[A-Za-z_$][A-Za-z0-9_$]*)+$/;

/**
 * An Android component a plugin adds to the app's manifest: an activity that receives an OAuth redirect, a
 * service that receives push messages, a receiver for alarms or `BOOT_COMPLETED`, or a content provider.
 *
 * - `name`: `.ClassName` for a class in the plugin's `android/` source. A provider may also name a library
 *   class by its full name (`androidx.core.content.FileProvider`).
 * - `launchMode` (activity only): needed by an activity that waits for a result in `onNewIntent`; with the
 *   default `standard` mode, Android starts a second copy instead.
 * - `foregroundServiceType` (service only): such as `dataSync` or `dataSync|mediaPlayback`.
 * - `authorities` (provider only, required) and `grantUriPermissions` (provider only). `authorities` may
 *   contain `${applicationId}`, so each environment gets its own.
 * - `metaData`: `<meta-data>` elements inside the component.
 *
 * Each field is only allowed on its type, so a mistake fails validation instead of being written out.
 */
const ManifestEntrySchema = z
  .object({
    type: z.enum(MANIFEST_ENTRY_TYPES),
    name: z.string().min(1),
    exported: z.boolean().default(false),
    launchMode: z.enum(["standard", "singleTop", "singleTask", "singleInstance"]).optional(),
    foregroundServiceType: z.string().min(1).optional(),
    authorities: z.string().min(1).optional(),
    grantUriPermissions: z.boolean().optional(),
    metaData: z.array(MetaDataSchema).default([]),
    intentFilters: z.array(IntentFilterSchema).default([]),
  })
  .superRefine((entry, ctx) => {
    const qualifiedAllowed = entry.type === "provider";
    if (!RELATIVE_CLASS_PATTERN.test(entry.name) && !(qualifiedAllowed && QUALIFIED_CLASS_PATTERN.test(entry.name))) {
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message:
          'must be a single-segment relative class reference starting with "." (e.g. ".BrowserAuthActivity"), ' +
          "resolved against the app's own namespace at build time — the same way the template's own " +
          '".MainActivity" entry already is. Wefter flattens every plugin\'s android/ source into one package, ' +
          'so a nested reference like ".auth.BrowserAuthActivity" can never resolve.' +
          (qualifiedAllowed
            ? ' A provider may also name a library class in full, e.g. "androidx.core.content.FileProvider".'
            : ""),
      });
    }
    const onlyOn: Array<[keyof typeof entry, (typeof MANIFEST_ENTRY_TYPES)[number]]> = [
      ["launchMode", "activity"],
      ["foregroundServiceType", "service"],
      ["authorities", "provider"],
      ["grantUriPermissions", "provider"],
    ];
    for (const [field, type] of onlyOn) {
      if (entry[field] !== undefined && entry.type !== type) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `is only allowed on a "${type}" entry, not a "${entry.type}"`,
        });
      }
    }
    if (entry.type === "provider" && entry.authorities === undefined) {
      ctx.addIssue({ code: "custom", path: ["authorities"], message: 'is required on a "provider" entry' });
    }
    if (entry.foregroundServiceType !== undefined) {
      for (const part of entry.foregroundServiceType.split("|")) {
        if (!(FOREGROUND_SERVICE_TYPES as readonly string[]).includes(part)) {
          ctx.addIssue({
            code: "custom",
            path: ["foregroundServiceType"],
            message: `"${part}" is not a foreground service type. Use one of: ${FOREGROUND_SERVICE_TYPES.join(", ")}`,
          });
        }
      }
    }
  });

/** An Android package name, such as `com.example.wallet`. */
const PACKAGE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

/**
 * One `<intent>` inside `<queries>`: an action, optional categories and optional `<data>`. Used to see apps
 * that handle an intent, such as `VIEW` for `https` links.
 */
const QueryIntentSchema = z.object({
  action: z.string().min(1),
  categories: z.array(z.string()).default([]),
  data: IntentFilterDataSchema.optional(),
});

/**
 * The other apps a plugin needs to see on Android 11+, which hides installed apps unless the manifest names
 * them: `packages` by package name, and `intents` by what they handle. Written into one `<queries>` element.
 */
const QueriesSchema = z.object({
  packages: z
    .array(z.string().regex(PACKAGE_NAME_PATTERN, { message: "must be a package name such as com.example.wallet" }))
    .default([]),
  intents: z.array(QueryIntentSchema).default([]),
});

/** An Android component declared by a plugin. */
export type ManifestEntry = z.infer<typeof ManifestEntrySchema>;
/** A `<meta-data>` element of a component declared by a plugin. */
export type ManifestMetaData = z.infer<typeof MetaDataSchema>;

/** An entitlement key, such as `aps-environment` or `com.apple.developer.associated-domains`. */
export const EntitlementKeySchema = z.string().regex(/^[A-Za-z0-9.-]+$/, {
  message: "must be an entitlement key such as aps-environment or com.apple.developer.associated-domains",
});
/** An entitlement value: a string, a boolean, or a list of strings. */
export const EntitlementValueSchema = z.union([z.string(), z.boolean(), z.array(z.string())]);
/** An entitlement value: a string, a boolean, or a list of strings. */
export type EntitlementValue = z.infer<typeof EntitlementValueSchema>;
/** The `<queries>` a plugin declares. */
export type ManifestQueries = z.infer<typeof QueriesSchema>;
/** One `<intent>` of a plugin's `<queries>`. */
export type QueryIntent = z.infer<typeof QueryIntentSchema>;

/** A plist value that is not a list or dictionary. */
const PlistScalarSchema = z.union([z.string(), z.number(), z.boolean()]);
/** A plist value nested at most `depth` lists or dictionaries deep. */
function plistValueSchema(depth: number): z.ZodType<PlistValue> {
  if (depth === 0) return PlistScalarSchema;
  const inner = plistValueSchema(depth - 1);
  return z.union([PlistScalarSchema, z.array(inner), z.record(z.string(), inner)]);
}
/** An `Info.plist` value: a string, number, boolean, or a list or dictionary of them. */
export type PlistValue = string | number | boolean | PlistValue[] | { [key: string]: PlistValue };
/** An `Info.plist` value, at most three lists or dictionaries deep. */
export const PlistValueSchema = plistValueSchema(3);

/**
 * `Info.plist` keys that other parts of Wefter write: the shell (bundle identity, launch screen, scenes),
 * `wefter.config.json` settings (orientation, status bar, URL schemes, languages, export compliance, App
 * Transport Security), and `permissions.ios` (usage descriptions). A plugin or the app setting them through
 * `ios.infoPlist` would end up with the key twice.
 */
const RESERVED_INFO_PLIST_KEYS = new Set([
  "LSRequiresIPhoneOS",
  "UILaunchStoryboardName",
  "UIApplicationSceneManifest",
  "UIStatusBarHidden",
  "NSAppTransportSecurity",
  "ITSAppUsesNonExemptEncryption",
  "WefterEnvironment",
]);
const RESERVED_INFO_PLIST_PATTERNS = [/^CFBundle/, /^UISupportedInterfaceOrientations/, /^NS\w*UsageDescription$/];

/** Why `key` can't be set through `ios.infoPlist`, or `null` when it can. */
export function reservedInfoPlistKeyReason(key: string): string | null {
  if (/^NS\w*UsageDescription$/.test(key)) return 'is a usage description: set it in "permissions.ios" instead';
  if (RESERVED_INFO_PLIST_KEYS.has(key) || RESERVED_INFO_PLIST_PATTERNS.some((p) => p.test(key))) {
    return "is written by the Wefter shell or by a wefter.config.json setting";
  }
  return null;
}

/** An `Info.plist` key that isn't reserved (see {@link reservedInfoPlistKeyReason}). */
export const InfoPlistKeySchema = z
  .string()
  .min(1)
  .superRefine((key, ctx) => {
    const reason = reservedInfoPlistKeyReason(key);
    if (reason) ctx.addIssue({ code: "custom", message: `"${key}" ${reason}` });
  });

/** An Android intent filter declared by a plugin. */
export type IntentFilter = z.infer<typeof IntentFilterSchema>;
/** The `<data>` attributes of an intent filter. */
export type IntentFilterData = z.infer<typeof IntentFilterDataSchema>;

/**
 * A `BGTaskScheduler` task identifier: reverse-DNS, such as `dev.example.sync.refresh`.
 */
export const BackgroundTaskIdSchema = z.string().regex(/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/, {
  message: 'A background task identifier is reverse-DNS, such as "dev.example.sync.refresh"',
});

/**
 * The newest `plugin.json` format this version of Wefter understands. Raise it in the release that adds
 * fields an older CLI would silently ignore, so plugins using them can say they need the newer CLI.
 */
export const LATEST_MANIFEST_VERSION = 6;

/**
 * A prebuilt library file inside the plugin package (`.aar` on Android, `.xcframework` on iOS): its path
 * relative to the package, or `{ path, sha256 }` to have sync check the file's checksum.
 */
export const BinaryRefSchema = z.union([
  z.string().min(1),
  z.object({
    path: z.string().min(1),
    sha256: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, { message: "must be a SHA-256 checksum: 64 hexadecimal characters" })
      .optional(),
  }),
]);
/** A prebuilt library file declared by a plugin. */
export type BinaryRef = z.infer<typeof BinaryRefSchema>;

/** A binary reference as `{ path, sha256? }`, whichever form `plugin.json` used. */
export function normalizeBinaryRef(ref: BinaryRef): { path: string; sha256?: string } {
  return typeof ref === "string" ? { path: ref } : ref;
}

/**
 * A Gradle dependency: a `group:artifact:version` coordinate (or `group:artifact` when a platform gives its
 * version), or `{ platform }` for a BoM such as `com.google.firebase:firebase-bom:35.1.0`, which sets the
 * versions of a family of libraries.
 */
export const GradleDependencySchema = z.union([z.string().min(1), z.object({ platform: z.string().min(1) })]);
/** A Gradle dependency declared by a plugin. */
export type GradleDependency = z.infer<typeof GradleDependencySchema>;

/** An extra Maven repository a plugin's dependencies come from. HTTPS only; credentials come from the app. */
export const MavenRepositorySchema = z.object({
  url: z.string().regex(/^https:\/\/[^\s]+$/, { message: "must be an https:// URL" }),
});

/** A native platform a plugin can support. */
export const PlatformSchema = z.enum(["android", "ios"]);
/** A native platform a plugin can support. */
export type Platform = z.infer<typeof PlatformSchema>;

/**
 * The whole `plugin.json`.
 *
 * - `name`: the bridge name, which also gives the native class name (see `classNameFor`).
 * - `manifestVersion`: the `plugin.json` format the plugin is written for (see `LATEST_MANIFEST_VERSION`).
 * - `wefter`: the semver range of Wefter CLI versions the plugin works with, such as `">=1.3 <2"`.
 * - `platforms`: the platforms the plugin supports. Without it, each platform that has an `android/` or
 *   `ios/` folder is supported.
 * - `permissions.android`: Android permissions to add to the manifest.
 * - `permissions.ios`: `Info.plist` usage descriptions, by key.
 * - `nativeDependencies`: Gradle coordinates and platforms (BoMs), local `.aar` files, extra Maven
 *   repositories, Gradle plugins, ProGuard rules, Swift packages and local `.xcframework`s the plugin needs.
 *   Platforms, `aars`, `repositories` and `xcframeworks` need `manifestVersion` 4.
 * - `requiredFiles`: files the app must provide through `nativeFiles` in `wefter.config.json`, by name
 *   (such as Firebase's `google-services.json`).
 * - `android.manifestEntries`: components to add to the Android manifest. Services, receivers and
 *   providers need `manifestVersion` 2.
 * - `android.metaData`: `<meta-data>` elements inside `<application>`, such as an SDK's API key from
 *   `pluginConfig`. Needs `manifestVersion` 3.
 * - `android.queries`: other apps the plugin needs to see on Android 11+. Needs `manifestVersion` 3.
 * - `ios.entitlements`: iOS entitlements the plugin needs, such as `aps-environment` for push
 *   notifications. Needs `manifestVersion` 2.
 * - `ios.infoPlist`: `Info.plist` keys of any type, such as `UIBackgroundModes`. Needs `manifestVersion` 3.
 * - `ios.backgroundTasks`: `BGTaskScheduler` identifiers the plugin's `performBackgroundTask` handles. Sync
 *   registers them at launch and adds them to `BGTaskSchedulerPermittedIdentifiers`. Needs
 *   `manifestVersion` 5.
 *
 * Files in `resources/android/` and `resources/ios/` are found by folder, not declared here; they need
 * `manifestVersion` 3 too.
 * - `methods`, `hooks`, `events`: what the plugin exposes; checked against its native source.
 * - `backgroundMethods`: those of `methods` that work with no screen, so background jobs may call them while
 *   the app is closed. Needs `manifestVersion` 6.
 * - `requires`: bridge names of other plugins this one can't work without; sync fails when the app lacks one.
 *   Needs `manifestVersion` 6.
 */
/** A declarative `wefter doctor` check declared by a plugin in `plugin.json`. */
export const DoctorCheckSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("nativeFile"),
    platform: PlatformSchema,
    file: z.string().min(1),
    label: z.string().min(1),
    validator: z.enum(["json", "googleServices"]).optional(),
    fix: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("entitlement"),
    key: EntitlementKeySchema,
    label: z.string().min(1),
    detail: z.string().min(1).optional(),
    fix: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("configAsset"),
    path: z.string().min(1),
    label: z.string().min(1),
    rule: z.enum(["transparentImage"]).optional(),
    missingWarning: z.string().min(1).optional(),
    fix: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("infoPlistKey"),
    key: InfoPlistKeySchema,
    label: z.string().min(1),
    fix: z.string().min(1).optional(),
  }),
]);

/** A declarative `wefter doctor` check. */
export type DoctorCheck = z.infer<typeof DoctorCheckSchema>;

/** Background script runtime entrypoints declared by a background-runner plugin. */
export const BackgroundRunnerSchema = z.object({
  runtime: z.string().min(1),
  ready: z.string().min(1),
});

/** Background script runtime entrypoints. */
export type BackgroundRunner = z.infer<typeof BackgroundRunnerSchema>;

/** A parsed `plugin.json`. */
export const PluginManifestSchema = z.object({
  name: z.string().min(1),
  manifestVersion: z.number().int().min(1).default(1),
  wefter: z.string().min(1).optional(),
  platforms: z.array(PlatformSchema).min(1).optional(),
  permissions: z
    .object({
      android: z.array(z.string()).default([]),

      ios: z.record(z.string(), z.string()).default({}),
    })
    .default({ android: [], ios: {} }),
  nativeDependencies: z
    .object({
      android: z
        .object({
          gradle: z.array(GradleDependencySchema).default([]),
          aars: z.array(BinaryRefSchema).default([]),
          repositories: z.array(MavenRepositorySchema).default([]),
          gradlePlugins: z
            .array(
              z.object({
                id: z.string().regex(/^[a-zA-Z][\w.-]*$/),
                version: z.string().min(1),
              }),
            )
            .default([]),
          proguardRules: z.string().optional(),
        })
        .optional(),
      ios: z
        .object({
          spm: z
            .array(
              z.object({
                url: z.string(),
                from: z.string(),
                product: z.string(),
              }),
            )
            .optional(),
          xcframeworks: z.array(BinaryRefSchema).default([]),
        })
        .optional(),
    })
    .default({}),
  requiredFiles: z
    .object({
      android: z.array(z.string()).default([]),
      ios: z.array(z.string()).default([]),
    })
    .default({ android: [], ios: [] }),
  android: z
    .object({
      manifestEntries: z.array(ManifestEntrySchema).default([]),
      metaData: z.array(MetaDataSchema).default([]),
      queries: QueriesSchema.default({ packages: [], intents: [] }),
      usesNotificationIcon: z.boolean().optional(),
    })
    .default({ manifestEntries: [], metaData: [], queries: { packages: [], intents: [] } }),
  ios: z
    .object({
      entitlements: z.record(EntitlementKeySchema, EntitlementValueSchema).default({}),
      infoPlist: z.record(InfoPlistKeySchema, PlistValueSchema).default({}),
      backgroundTasks: z
        .array(BackgroundTaskIdSchema)
        .refine((ids) => new Set(ids).size === ids.length, { message: "Background task identifiers must be unique" })
        .default([]),
    })
    .default({ entitlements: {}, infoPlist: {}, backgroundTasks: [] }),
  methods: z.array(z.string()).default([]),
  backgroundMethods: z.array(z.string()).default([]),
  backgroundRunner: BackgroundRunnerSchema.optional(),
  doctor: z.array(DoctorCheckSchema).optional(),
  requires: z.array(z.string().min(1)).default([]),
  hooks: z.array(z.string()).default([]),
  events: z.array(z.string()).default([]),
});

/** A parsed `plugin.json`. */
export type PluginManifest = z.infer<typeof PluginManifestSchema>;
