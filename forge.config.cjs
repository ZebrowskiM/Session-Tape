module.exports = {
  packagerConfig: {
    asar: { unpackDir: "node_modules/@img" },
    executableName: "session-tape",
    appBundleId: "org.sessiontape.desktop",
    ignore: [/^\/(src|test|out)(\/|$)/, /^\/tsconfig\.json$/],
  },
  makers: [{ name: "@electron-forge/maker-zip", platforms: ["darwin", "linux", "win32"] }],
};
