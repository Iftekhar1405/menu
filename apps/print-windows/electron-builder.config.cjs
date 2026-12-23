/**
 * The installer. `appId` and `productName` can never change once a shop has
 * the app: they are how Windows and the updater know it is the same one.
 *
 * dist/ is the whole app. Packages are all bundled into it, which is why
 * package.json lists every one as a devDependency: anything else would be
 * shipped beside it, our own source included, and installers are public.
 */
const { PRINT_APP_RELEASE_REPO: repo, PRINT_APP_UPDATE_URL: url } = process.env;
if (!url && !/^[\w.-]+\/[\w.-]+$/.test(repo ?? "")) {
  throw new Error("Set PRINT_APP_RELEASE_REPO to the GitHub repository for installers, as owner/name");
}

module.exports = {
  appId: "solutions.irad.kotprinter",
  productName: "supermenu KOT Printer",
  directories: { app: "dist", output: "release", buildResources: "assets" },
  electronVersion: require("electron/package.json").version,
  // The one already here, and tested with.
  electronDist: "node_modules/electron/dist",
  files: ["*.js", "*.node", "package.json", "assets/**", "ui/**", "!**/node_modules/**"],
  asarUnpack: ["*.node"],
  npmRebuild: false,
  // Hindi comes from our own words; these are Chromium's.
  electronLanguages: ["en-US", "hi"],
  win: { target: [{ target: "nsis", arch: "x64" }], icon: "assets/icon.ico" },
  nsis: {
    oneClick: true,
    perMachine: false,
    deleteAppDataOnUninstall: true,
    include: "installer.nsh",
    // No version in it, so that one download link always works.
    artifactName: "supermenu-kot-printer-setup.${ext}",
  },
  // A URL is for trying updates out from this PC.
  publish: url
    ? { provider: "generic", url }
    : { provider: "github", owner: repo.split("/")[0], repo: repo.split("/")[1] },
};
