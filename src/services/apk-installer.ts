import { registerPlugin } from "@capacitor/core";

export interface ApkInstallerPlugin {
  install(options: { filePath: string }): Promise<void>;
}

const ApkInstaller = registerPlugin<ApkInstallerPlugin>("ApkInstaller");

export default ApkInstaller;
