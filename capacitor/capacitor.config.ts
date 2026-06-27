import { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.skrunk.dabber",
  appName: "Dr Dabber Switch",
  webDir: "../dist",
  server: {
    androidScheme: "https",
  },
  plugins: {
    BluetoothLe: {
      displayStrings: {
        scanning: "Scanning for Switch...",
        cancel: "Cancel",
        availableDevices: "Available devices",
        noDeviceFound: "No Switch found. Make sure the device is on.",
      },
    },
  },
};

export default config;
