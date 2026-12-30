import { z } from "zod";
import {
  EntitlementKeySchema,
  EntitlementValueSchema,
  InfoPlistKeySchema,
  PlistValueSchema,
} from "@wefterjs/registry-codegen";

/**
 * Schemes a deep link may not use: web and system schemes, the iOS shell's own asset scheme (`app`), and
 * `wefter`, which every Wefter app would otherwise share.
 */
const RESERVED_DEEP_LINK_SCHEMES = new Set([
  "http",
  "https",
  "file",
  "content",
  "data",
  "about",
  "javascript",
  "intent",
  "app",
  "wefter",
]);

/**
 * A custom URL scheme the app opens for, such as `myshop` for `myshop://product/42`. Lower case, so browsers
 * and both platforms match it the same way; `.auth` endings are kept for the Browser plugin's sign-in
 * redirects (`<app id>.auth`).
 */
const DeepLinkSchemeSchema = z
  .string()
  .regex(/^[a-z][a-z0-9+.-]*$/, "must be lower case, start with a letter and use only a-z, 0-9, +, . and -")
  .refine((scheme) => !RESERVED_DEEP_LINK_SCHEMES.has(scheme), {
    message: "is reserved; choose a scheme of your own, such as your app's name",
  })
  .refine((scheme) => !scheme.endsWith(".auth"), {
    message: "ends in .auth, which is kept for sign-in redirects (<app id>.auth)",
  });

/** A web domain whose `https` links open the app, such as `shop.example.com`: a lower-case host name only. */
const DeepLinkDomainSchema = z
  .string()
  .regex(
    /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    "must be a lower-case host name such as shop.example.com, without https://, a path or a port",
  );

/**
 * A path of the verified domains that opens the app: an exact path (`/about`) or a prefix ending in `*`
 * (`/product/*`). `*` alone means every path. Both platforms support exactly these two forms.
 */
const DeepLinkPathSchema = z
  .string()
  .regex(/^(\*|\/[^*?#\s]*\*?)$/, 'must be "*", an exact path such as /about, or a prefix such as /product/*');

/** A list that may not name the same value twice. */
function uniqueList<T extends z.ZodTypeAny>(item: T) {
  return z.array(item).refine((values) => new Set(values).size === values.length, {
    message: "must not list a value twice",
  });
}

/**
 * Deep link settings.
 *
 * - `schemes`: custom URL schemes (`myshop://…`).
 * - `domains`: web domains whose `https` links open the app once verified (Android App Links, iOS Universal
 *   Links). Each domain must serve the files from `wefter deep-links files`.
 * - `paths`: which paths of those domains open the app; every path when left out.
 *
 * Set at the top level they apply to every environment; set in an environment, each field given replaces
 * the top-level one for that environment.
 */
const DeepLinksSchema = z.object({
  schemes: uniqueList(DeepLinkSchemeSchema).optional(),
  domains: uniqueList(DeepLinkDomainSchema).optional(),
  paths: uniqueList(DeepLinkPathSchema).optional(),
});

/**
 * Keyboard settings.
 *
 * - `accessoryBar`: shows the bar iOS puts above the keyboard in web forms (previous, next and Done). Off by
 *   default, as in native apps. Android has no such bar.
 */
const KeyboardSchema = z.object({
  accessoryBar: z.boolean().optional(),
});

/**
 * What kind of app this is, which sets the defaults of `systemBars`, `gestures`, `audio` and `text`:
 *
 * - `app` (the default): visible bars, the iOS swipe back through history, zoom and long press as in a
 *   browser.
 * - `game`: hidden bars, protected screen edges, no swipe back, zoom, long press or overscroll, sound that
 *   may start without a tap, and text that ignores the system font size.
 */
export const ProfileSchema = z.enum(["app", "game"]);

/**
 * The status bar and, on Android, the navigation bar.
 *
 * - `hidden`: hides them; a swipe from the edge shows them for a moment. On iOS the home indicator fades out.
 * - `icons`: their icon colour, `auto` (suits `launchBackground`), `dark` or `light`.
 */
const SystemBarsSchema = z.object({
  hidden: z.boolean().optional(),
  icons: z.enum(["auto", "dark", "light"]).optional(),
});

/** An area of the page in CSS pixels, from its top left corner. */
const GestureAreaSchema = z.object({
  x: z.number().min(0),
  y: z.number().min(0),
  width: z.number().positive(),
  height: z.number().positive(),
});

/**
 * Touch gestures the app's web view responds to.
 *
 * - `swipeBack`: the iOS swipe from the left edge: `history` (back through the web view's history), `page`
 *   (sent to `onBack()` listeners) or `false`.
 * - `zoom`: pinch and double-tap zoom, as the page's viewport allows.
 * - `longPress`: link previews, the text selection callout, tap highlights and dragging images and links.
 * - `overscroll`: Android's stretch at the ends of a scrolled page.
 * - `edgeProtection`: holds back the system's edge gestures where the page needs the touches: `true` for the
 *   lowest 200dp of both side edges on Android (back still works above), or areas; iOS defers every edge.
 */
const GesturesSchema = z.object({
  swipeBack: z.union([z.enum(["history", "page"]), z.literal(false)]).optional(),
  zoom: z.boolean().optional(),
  longPress: z.boolean().optional(),
  overscroll: z.boolean().optional(),
  edgeProtection: z.union([z.boolean(), z.array(GestureAreaSchema)]).optional(),
});

/**
 * Sound and video.
 *
 * - `autoplay`: media may start playing without a tap.
 * - `silentSwitch`: on iOS, whether sound follows the silent switch: `auto` (Web Audio follows it, media
 *   elements don't), `respect` (everything follows it and mixes with other apps' audio) or `ignore`.
 */
const AudioSchema = z.object({
  autoplay: z.boolean().optional(),
  silentSwitch: z.enum(["auto", "respect", "ignore"]).optional(),
});

/** Text: `followSystemSize` scales the page's text with Android's font size setting (on by default). */
const TextSchema = z.object({
  followSystemSize: z.boolean().optional(),
});

/** The message iOS shows when asking for a permission, such as "Used to scan receipts". */
const UsageDescriptionSchema = z.string().trim().min(1, "must be the message shown when asking for the permission");

/**
 * Device access the web app itself uses through standard web APIs: `camera` (`getUserMedia` video and
 * taking photos from `<input type="file">`), `microphone` (`getUserMedia` audio) and `location`
 * (`navigator.geolocation`). Each value is the message iOS shows when asking; Android asks with its own
 * wording. Plugins declare their own permissions and do not need these.
 */
const PermissionsSchema = z
  .object({
    camera: UsageDescriptionSchema.optional(),
    microphone: UsageDescriptionSchema.optional(),
    location: UsageDescriptionSchema.optional(),
  })
  .strict();

/**
 * One build environment, such as `development` or `production`. Each is installed as a separate app, and
 * may override the top-level `deepLinks` (for example a `myshop-dev` scheme for development builds).
 */
/**
 * Files a native SDK reads from the app, such as Firebase's `google-services.json` (Android) and
 * `GoogleService-Info.plist` (iOS), as paths relative to the project.
 */
const NativeFilesSchema = z
  .object({
    android: z.array(z.string().min(1)).default([]),
    ios: z.array(z.string().min(1)).default([]),
  })
  .strict();

/**
 * The app's iOS settings. `entitlements` wins over every plugin's `ios.entitlements` for the same key: a
 * value replaces theirs, and `null` removes the key. An environment's own `ios.entitlements` wins over the
 * top-level one.
 */
const IosAppSchema = z
  .object({
    entitlements: z.record(EntitlementKeySchema, EntitlementValueSchema.nullable()).default({}),
  })
  .strict();

/**
 * The app's iOS settings that apply to every environment: `entitlements` as above, plus
 *
 * - `infoPlist`: `Info.plist` keys. A value replaces a plugin's `ios.infoPlist` value for the key (and
 *   settles a conflict between plugins); `null` removes the key. Keys Wefter writes itself are refused.
 * - `privacyManifest`: a `PrivacyInfo.xcprivacy` of the app's own (for example for the web app's analytics),
 *   relative to the project, merged with the shell's and plugins'.
 */
const IosTopLevelSchema = IosAppSchema.extend({
  infoPlist: z.record(InfoPlistKeySchema, PlistValueSchema.nullable()).default({}),
  privacyManifest: z.string().min(1).optional(),
}).strict();

/**
 * The app's value for an application-level Android `<meta-data>`: `{ "value": … }` or `{ "resource": … }`
 * replaces a plugin's (and settles a conflict between plugins), `null` leaves the element out.
 */
const AppMetaDataSchema = z.union([
  z.object({ value: z.string() }).strict(),
  z.object({ resource: z.string().min(1) }).strict(),
  z.null(),
]);

/** Environment variables holding a Maven repository's username and password. */
const RepositoryCredentialsSchema = z
  .object({
    usernameEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "must be an environment variable name"),
    passwordEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "must be an environment variable name"),
  })
  .strict();

/**
 * The app's Android settings that override plugins':
 *
 * - `metaData`: application-level `<meta-data>`, by name.
 * - `platformVersions`: the version of a Gradle platform (BoM), by `group:artifact`. It wins over every
 *   plugin's, and settles two plugins asking for different versions.
 * - `repositoryCredentials`: for a plugin's Maven repository that needs a login, by URL, the environment
 *   variables holding the username and password. Nothing secret goes into the project.
 */
const AndroidAppSchema = z
  .object({
    metaData: z.record(z.string().min(1), AppMetaDataSchema).default({}),
    platformVersions: z
      .record(z.string().regex(/^[\w.-]+:[\w.-]+$/, "must be group:artifact"), z.string().min(1))
      .default({}),
    repositoryCredentials: z
      .record(z.string().regex(/^https:\/\//, "must be an https:// URL"), RepositoryCredentialsSchema)
      .default({}),
  })
  .strict();

const EnvironmentSchema = z.object({
  appId: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, "Invalid Android application ID"),
  appName: z.string(),

  iosBundleId: z.string().optional(),
  deepLinks: DeepLinksSchema.optional(),
  /** This environment's iOS entitlement overrides, applied over the top-level `ios.entitlements`. */
  ios: IosAppSchema.optional(),
  /** This environment's native files; replaces the top-level `nativeFiles` for a platform it lists. */
  nativeFiles: z
    .object({ android: z.array(z.string().min(1)).optional(), ios: z.array(z.string().min(1)).optional() })
    .strict()
    .optional(),
});

/**
 * A site the app's pages may embed: `https://host[:port]`, `https://*.example.com` for any subdomain, or
 * `http://localhost[:port]` for development.
 */
const FrameOriginSchema = z
  .string()
  .regex(
    /^(https:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d+)?|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/i,
    'must be an origin such as "https://pay.example.com" or "https://*.example.com", without a path',
  );

/** A plugin method a site may call directly: `plugin.method`, or `plugin.*` for all of them. */
const FramePluginMethodSchema = z
  .string()
  .regex(/^[a-zA-Z][\w-]*\.(\*|[a-zA-Z_]\w*)$/, 'must be "plugin.method" or "plugin.*"');

/**
 * Other sites the app's pages may show in iframes (`allow`), and the plugin methods some of them may call
 * directly (`plugins`, by exact origin). Without `plugins`, a site talks to the app only through
 * `exposeToFrames()` in `@wefterjs/core`.
 */
const FramesSchema = z
  .object({
    allow: z.array(FrameOriginSchema).default([]),
    plugins: z
      .record(
        FrameOriginSchema.refine((origin) => !origin.includes("*"), {
          message: "must be an exact origin; wildcards can't be granted plugins",
        }),
        z.array(FramePluginMethodSchema),
      )
      .default({}),
  })
  .strict();

/** A language tag, such as `en`, `fr`, `pt-BR` or `zh-Hans`. */
const LanguageSchema = z
  .string()
  .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 'must be a language tag such as "fr" or "pt-BR"');

/**
 * The languages the app is in (`languages`; English is always included), and text that replaces or adds
 * to the shell's and plugins' (`messages`, by language and key). The keys `app.name`,
 * `permissions.camera`, `permissions.microphone`, `permissions.location` and `infoPlist.<Key>` translate
 * the app's name and permission messages.
 */
const LocalizationSchema = z
  .object({
    languages: z.array(LanguageSchema).optional(),
    messages: z.record(LanguageSchema, z.record(z.string(), z.string())).default({}),
  })
  .strict();

/**
 * Names Gradle reserves for its own source sets and build types, which an environment (a product flavor)
 * cannot use.
 */
const RESERVED_ENVIRONMENT_NAMES = new Set(["main", "test", "androidTest", "testFixtures", "debug", "release"]);

/**
 * An environment name, such as `staging`. It becomes an Android product flavor and an Xcode build
 * configuration (`Release-Staging`), so it starts with a lower-case letter and uses only letters and digits.
 */
const EnvironmentNameSchema = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]*$/, "must start with a lower-case letter and use only letters and digits")
  .refine((name) => !RESERVED_ENVIRONMENT_NAMES.has(name), {
    message: "is reserved by Gradle (main, test, androidTest, testFixtures, debug and release are taken)",
  });

/** The app version shown in the stores, such as `1.4.0`: three whole numbers, as the App Store requires. */
export const APP_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/** Highest build number Google Play accepts as a `versionCode`. */
export const MAX_BUILD_NUMBER = 2_100_000_000;

/** Android output formats: an APK to install directly, an App Bundle for Google Play, or both. */
export const ANDROID_FORMATS = ["apk", "aab", "both"] as const;
export type AndroidFormat = (typeof ANDROID_FORMATS)[number];

/**
 * How an iOS release is exported, with Xcode's current names. The older names (`app-store`, `ad-hoc`,
 * `development`) are accepted and mapped to these.
 */
export const IOS_EXPORT_METHODS = ["app-store-connect", "release-testing", "enterprise", "debugging"] as const;
export type IosExportMethod = (typeof IOS_EXPORT_METHODS)[number];

/** Older export method names and the current names they map to. */
export const LEGACY_IOS_EXPORT_METHODS: Record<string, IosExportMethod> = {
  "app-store": "app-store-connect",
  "ad-hoc": "release-testing",
  development: "debugging",
};

/** An export method in either the current or the older naming, normalised to the current one. */
const IosExportMethodSchema = z
  .string()
  .transform((value) => LEGACY_IOS_EXPORT_METHODS[value] ?? value)
  .pipe(z.enum(IOS_EXPORT_METHODS));

/**
 * Build settings.
 *
 * - `output`: folder the built files are copied to, relative to the project (default `build`).
 * - `android.format`: what a build produces; release builds default to `both`, debug builds to `apk`.
 * - `ios.exportMethod`: how a release `.ipa` is exported (default `app-store-connect`).
 * - `ios.usesNonExemptEncryption`: written to `Info.plist` as `ITSAppUsesNonExemptEncryption`, so App Store
 *   Connect stops asking about encryption on every upload. `false` for apps that only use HTTPS.
 */
const BuildSchema = z.object({
  output: z.string().min(1).default("build"),
  android: z
    .object({
      format: z.enum(ANDROID_FORMATS).optional(),
    })
    .default({}),
  ios: z
    .object({
      exportMethod: IosExportMethodSchema.default("app-store-connect"),
      usesNonExemptEncryption: z.boolean().optional(),
    })
    .default({ exportMethod: "app-store-connect" }),
});

/**
 * Android release signing. Any value may be written as `${VAR}` to read it from the environment (`.env` is
 * loaded); the `WEFTER_KEYSTORE_PATH`, `WEFTER_KEY_ALIAS`, `WEFTER_KEYSTORE_PASSWORD` and
 * `WEFTER_KEY_PASSWORD` variables take precedence over the config. `keyPassword` falls back to
 * `storePassword`.
 */
const AndroidSigningSchema = z.object({
  keystorePath: z.string(),
  keyAlias: z.string(),
  storePassword: z.string().optional(),
  keyPassword: z.string().optional(),
});

/**
 * iOS release signing. `provisioningProfile` (with `signingIdentity`) switches to manual signing;
 * `appStoreConnect` is an App Store Connect API key, which lets automatic signing create certificates and
 * profiles on a CI machine. Any value may be written as `${VAR}`; the `WEFTER_IOS_*` and `WEFTER_ASC_*`
 * variables take precedence over the config.
 */
const IosSigningSchema = z.object({
  teamId: z.string(),
  provisioningProfile: z.string().optional(),
  signingIdentity: z.string().optional(),
  appStoreConnect: z
    .object({
      keyPath: z.string(),
      keyId: z.string(),
      issuerId: z.string(),
    })
    .optional(),
});

/** Release signing for each platform. Either may be left out. */
const SigningSchema = z.object({
  android: AndroidSigningSchema.optional(),
  ios: IosSigningSchema.optional(),
});

/**
 * Moves settings written in an older shape to the current one, so existing projects keep working:
 * `signing: { keystorePath, keyAlias }` becomes `signing.android`, and `iosSigning` becomes `signing.ios`.
 * See {@link legacyConfigNotes} for the messages telling the developer to update.
 */
export function migrateLegacyConfig(raw: unknown): unknown {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const config = { ...(raw as Record<string, unknown>) };
  const signing = config.signing;

  if (signing && typeof signing === "object" && ("keystorePath" in signing || "keyAlias" in signing)) {
    config.signing = { android: signing };
  }

  if (config.iosSigning !== undefined) {
    const current = (config.signing ?? {}) as Record<string, unknown>;
    if (current.ios === undefined) config.signing = { ...current, ios: config.iosSigning };
    delete config.iosSigning;
  }

  if (config.landscape !== undefined) {
    if (config.landscape === true && config.orientation === undefined) config.orientation = "landscape";
    delete config.landscape;
  }

  return config;
}

/**
 * Background work (`@wefterjs/background`): `entry` is the script with the app's background tasks, relative
 * to the project, such as `src/background.ts`. Sync bundles it on its own, apart from the web app.
 */
const BackgroundSchema = z.object({ entry: z.string().min(1) }).strict();

/**
 * Notifications (`@wefterjs/notifications`), for Android; iOS uses the app icon:
 *
 * - `icon`: a PNG or SVG with a transparent background. Android draws only its shape, in one colour.
 * - `color`: the colour of the icon and the app's name in the notification.
 * - `exactAlarms`: asks for the permission to show scheduled notifications at the exact minute
 *   (`exact: true`). Google Play allows it only for apps such as alarm clocks and calendars.
 */
const NotificationsSchema = z
  .object({
    icon: z.string().min(1).optional(),
    color: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/, "must be a 6-digit hex color, e.g. #3366FF")
      .optional(),
    exactAlarms: z.boolean().default(false),
  })
  .strict();

/**
 * The orientations the app is shown in:
 *
 * - `portrait` (the default): portrait only on phones. Tablets rotate freely, as the App Store requires of
 *   iPad apps and Android 16 does for large screens.
 * - `landscape`: landscape only, either way up, on phones and tablets.
 * - `any`: every orientation the device allows.
 */
export const OrientationSchema = z.enum(["portrait", "landscape", "any"]);

/** Messages for each setting written in an older shape, telling the developer what to change. */
export function legacyConfigNotes(raw: unknown): string[] {
  if (raw === null || typeof raw !== "object") return [];
  const config = raw as Record<string, unknown>;
  const notes: string[] = [];
  const signing = config.signing;
  if (signing && typeof signing === "object" && ("keystorePath" in signing || "keyAlias" in signing)) {
    notes.push('"signing": { keystorePath, keyAlias } has moved to "signing": { "android": { … } }');
  }
  if (config.iosSigning !== undefined) {
    notes.push('"iosSigning" has moved to "signing": { "ios": { … } }');
  }
  if (config.landscape === true) {
    notes.push('"landscape": true is now "orientation": "landscape"');
  } else if (config.landscape !== undefined) {
    notes.push(
      '"landscape" has been replaced by "orientation". Apps are now portrait on phones by default; ' +
        'set "orientation": "any" to let the app rotate',
    );
  }
  return notes;
}

/**
 * Schema of `wefter.config.json`.
 *
 * - `plugins`: package names of the plugins to include.
 * - `pluginsDir`: where those packages are installed.
 * - `webDir`: the web app's build output.
 * - `pluginConfig`: values for `${key}` placeholders in plugin manifests.
 * - `environments`: app id, name, optional iOS bundle id, deep link and iOS entitlement overrides per
 *   environment.
 * - `ios.entitlements`: iOS entitlements that override plugins' (`null` removes one).
 * - `ios.infoPlist`: `Info.plist` keys that override plugins' `ios.infoPlist` (`null` removes one).
 * - `ios.privacyManifest`: the app's own privacy manifest, merged with the shell's and plugins'.
 * - `android.metaData`: application-level `<meta-data>` that overrides plugins' (`null` removes one).
 * - `android.platformVersions`: Gradle platform (BoM) versions that override plugins'.
 * - `android.repositoryCredentials`: environment variables with the login for plugins' Maven repositories.
 * - `icon`, `launchBackground`, `splash`, `orientation`: app look and orientation.
 * - `deepLinks`: custom URL schemes and verified web domains the app opens for.
 * - `keyboard`: keyboard behaviour in the web view.
 * - `background`: the script that runs background tasks.
 * - `notifications`: the notification icon and colour, and exact alarms, on Android.
 * - `profile`, `systemBars`, `gestures`, `audio`, `text`: the kind of app, and the system bars, gestures,
 *   sound and text size it starts with.
 * - `permissions`: camera, microphone and location used by the web app itself, with the iOS messages.
 * - `frames`: other sites the app's pages may embed, and plugin methods some of them may call.
 * - `localization`: the app's languages, and text replacing the shell's and plugins'.
 * - `nativeFiles`: files native SDKs read, such as Firebase's (also per environment).
 * - `version`, `buildNumber`: the app version (`1.4.0`) and build number (`42`) the stores see.
 * - `build`: output folder, Android format and iOS export settings.
 * - `signing`: release signing, `android` and `ios`.
 *
 * Settings in an older shape are moved to the current one first; see {@link migrateLegacyConfig}.
 */
export const WefterConfigSchema = z.preprocess(
  migrateLegacyConfig,
  z.object({
    plugins: z.array(z.string()).default([]),
    pluginsDir: z.string().default("node_modules"),
    webDir: z.string().default("dist"),
    pluginConfig: z.record(z.string(), z.string()).default({}),
    environments: z.record(EnvironmentNameSchema, EnvironmentSchema).default({
      development: { appId: "dev.wefter.bridge.dev", appName: "Wefter (Dev)" },
    }),
    icon: z.string().optional(),
    launchBackground: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/, "launchBackground must be a 6-digit hex color, e.g. #14161C")
      .optional(),

    orientation: OrientationSchema.optional(),

    frames: FramesSchema.optional(),

    localization: LocalizationSchema.optional(),

    nativeFiles: NativeFilesSchema.optional(),

    ios: IosTopLevelSchema.optional(),

    android: AndroidAppSchema.optional(),

    deepLinks: DeepLinksSchema.optional(),

    keyboard: KeyboardSchema.optional(),

    background: BackgroundSchema.optional(),

    notifications: NotificationsSchema.optional(),

    profile: ProfileSchema.optional(),
    systemBars: SystemBarsSchema.optional(),
    gestures: GesturesSchema.optional(),
    audio: AudioSchema.optional(),
    text: TextSchema.optional(),

    permissions: PermissionsSchema.optional(),

    splash: z
      .union([
        z.literal(false),
        z
          .object({
            source: z.string(),
            minDuration: z.number().min(0).max(20000).default(0),
            maxDuration: z.number().min(0).max(20000).default(5000),
            dismissOn: z.enum(["ready", "timer"]).default("ready"),
            transition: z.enum(["fade", "none"]).default("fade"),
          })
          .refine((s) => s.minDuration <= s.maxDuration, {
            message: "splash.minDuration must not be greater than splash.maxDuration",
            path: ["minDuration"],
          }),
      ])
      .optional(),
    version: z.string().regex(APP_VERSION_PATTERN, "must be three numbers such as 1.4.0").optional(),
    buildNumber: z.number().int().min(1).max(MAX_BUILD_NUMBER).optional(),

    build: BuildSchema.default({ output: "build", android: {}, ios: { exportMethod: "app-store-connect" } }),

    signing: SigningSchema.optional(),
  }),
);

/** A parsed `wefter.config.json`, with defaults applied. */
export type WefterConfig = z.infer<typeof WefterConfigSchema>;

/** The `permissions` the web app uses, as written in the config. */
export type AppPermissionsConfig = z.infer<typeof PermissionsSchema>;

/** `profile` from `wefter.config.json`. */
export type AppProfile = z.infer<typeof ProfileSchema>;

/** An area in `gestures.edgeProtection`. */
export type GestureArea = z.infer<typeof GestureAreaSchema>;

/** `orientation` from `wefter.config.json`. */
export type AppOrientation = z.infer<typeof OrientationSchema>;

/** `frames` from `wefter.config.json`. */
export type FramesConfig = z.infer<typeof FramesSchema>;

/** `notifications` from `wefter.config.json`. */
export type NotificationsConfig = z.infer<typeof NotificationsSchema>;

/** `localization` from `wefter.config.json`. */
export type LocalizationConfig = z.infer<typeof LocalizationSchema>;

/** `nativeFiles` from `wefter.config.json`. */
export type NativeFilesConfig = z.infer<typeof NativeFilesSchema>;

/** Android signing settings as written in the config. */
export type AndroidSigningConfig = z.infer<typeof AndroidSigningSchema>;

/** iOS signing settings as written in the config. */
export type IosSigningConfig = z.infer<typeof IosSigningSchema>;
