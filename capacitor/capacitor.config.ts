import { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.skrunk.dabber",
  appName: "Skrunk Switch Controller",
  webDir: "../dist",
  server: {
    androidScheme: "https",
  },
  ios: {
    infoPlist: {
      UIBackgroundModes: ["bluetooth-central"],
      NSBluetoothAlwaysUsageDescription: "This app uses Bluetooth to find and control your Switch 2 device.",
      NSBluetoothPeripheralUsageDescription: "This app uses Bluetooth to find and control your Switch 2 device.",
    },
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
