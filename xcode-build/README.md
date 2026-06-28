# iOS Build - Skrunk Switch Controller

This folder has everything you need. No Android stuff, no extra files. Just this folder.

## What You Need

- A Mac (any Mac that can run Xcode)
- macOS 14+ (Sonoma or newer)
- About 30 minutes for first-time setup (mostly downloads)

## Step 1: Install Prerequisites

Open Terminal (search for it in Spotlight or find it in Applications > Utilities). Run each command one at a time.

### Xcode
Open the App Store, search for "Xcode", click Install. It is several GB so it will take a while. Once installed, open Xcode once, agree to the license, let it finish.

### Command Line Tools
In Terminal, paste this and press Enter:

```
xcode-select --install
```

A popup appears. Click "Install". Wait for it to finish.

### Homebrew
In Terminal, paste this and press Enter:

```
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

It may ask for your password. Type it and press Enter. When done, it prints "Next Steps" - follow those.

### Node.js
In Terminal:

```
brew install node
```

### CocoaPods
In Terminal:

```
sudo gem install cocoapods
```

Type your password when asked.

## Step 2: Build the App

In Terminal, navigate to this folder. If the folder is on your Desktop, the command is:

```
cd ~/Desktop/xcode-build
```

Then run:

```
chmod +x build-ios.sh
./build-ios.sh
```

The script installs everything, builds the web app, creates the Xcode project, and opens Xcode. It may take a few minutes.

## Step 3: Sign and Run in Xcode

With the Xcode project open:

1. Click the project name at the top of the left sidebar
2. Click "Signing & Capabilities"
3. Check "Automatically manage signing"
4. Pick your name from the Team dropdown
5. If it says "No team", create a free Apple ID at appleid.apple.com, add it in Xcode > Settings > Accounts
6. Connect an iPhone or iPad to your Mac via USB (Bluetooth will not work in the simulator)
7. Select your device at the top next to the Play button (not "Any iOS Simulator")
8. Press Cmd+R or click Play

## Step 4: Trust the App on Your Phone

1. On your iPhone/iPad, go to Settings > General > VPN & Device Management
2. Tap your Apple ID name under "Developer App"
3. Tap "Trust"
4. Open the app on your home screen

## Troubleshooting

**CocoaPods error** - Run `sudo gem install cocoapods` again, restart Terminal, run the build script again.

**Signing error in Xcode** - Make sure you selected a team in Signing & Capabilities. If you don't have one, make a free Apple ID.

**Bluetooth not working** - You must run the app on a real iPhone/iPad, not the simulator. BLE does not work in the simulator.

**App shows white screen** - Run `./build-ios.sh` again from start to finish. The web assets need to be rebuilt and synced.

**"Already exists" warning from `cap add ios`** - That is fine. It means the iOS folder already exists. If you changed the config and need to regenerate, delete the ios/ folder first: `rm -rf ios` then run `./build-ios.sh` again.
