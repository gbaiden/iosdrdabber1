# Dr. Dabber Switch 2 - Reverse Engineered API Documentation

**IMPORTANT: This information is provided for educational and curiosity purposes ONLY. NOT responsible for ANY damage from using this information or code. If you think that this code comes with warranty or anyone but YOU is responsible, in totality, for its use and the outcomes of that use, YOU ARE EXPRESSLY BARRED FROM USING THIS INFORMATION OR CODE FOR ANY PURPOSE**

Complete reverse-engineered documentation of the Dr. Dabber Switch 2 Bluetooth Low Energy protocol. This repository provides detailed API specifications and reference implementations for building custom control applications.

![Python 3.10+](https://img.shields.io/badge/python-3.10+-blue.svg)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

## API Documentation

The complete reverse-engineered protocol specification is available in [DR_DABBER_SWITCH2_API.md](DR_DABBER_SWITCH2_API.md). This document provides comprehensive technical details including:

- **BLE Service & Characteristics**: GATT service UUIDs and characteristic specifications
- **Command Packets**: Complete packet structures for all device commands
- **Notification Formats**: Real-time status update packet specifications
- **Cloud API Reference**: Documentation of official app endpoints (for reference only)

### Protocol Overview

The Switch 2 uses Bluetooth Low Energy (BLE) with a Telink semiconductor chip. Communication happens via two GATT characteristics under the service UUID `0000fec0-0000-1000-8000-00805f9b34fb`:

- **Write Characteristic** (`0000fec1-...`): Send commands to device
- **Notify Characteristic** (`0000fec2-...`): Receive real-time status updates

All commands follow a standardized packet format with command ID, parameters, and CRC checksum.

### Command Reference

| Command | ID | Parameters | Description |
|---------|-----|------------|-------------|
| Time Sync | `b1` | Unix timestamp | Sync device clock with current time |
| Temperature | `b3` | Profile (1-5), Temp (°F) | Set temperature for a specific profile |
| Heat Mode | `b5` | Profile, Mode (0-2) | Set heat mode: Steady/Ascent/Descent |
| Hold Time | `b7` | Profile, Seconds | Set session duration (1-300s) |
| Settings | `b9` | Various flags | Control profile selection, haptic, LEDs, heat start/stop |
| Cleaning | `c6` | On/Off flag | Enable/disable cleaning assist mode |
| Device Name | `d1` | UTF-8 string | Set custom device name |

### Important Protocol Notes

**You cannot directly set a temperature and activate it.** The protocol requires a two-step process:

1. **Configure a profile**: Use the Temperature command (`b3`) to set the desired temperature for a profile (1-5)
2. **Activate the profile**: Use the Settings command (`b9`) to select and activate that profile

This is how the device firmware is designed. Direct temperature control is not supported by the hardware protocol.

### Example: Setting Temperature

```python
# Step 1: Configure profile 3 with 500°F
await controller.set_temperature(500, profile=3)

# Step 2: Activate profile 3
await controller.set_profile(3)
await controller.start_heat()
```

See [DR_DABBER_SWITCH2_API.md](DR_DABBER_SWITCH2_API.md) for complete packet specifications and additional protocol details.

## Reference Applications

This repository includes several reference applications demonstrating the API. **These applications are experimental and provided as-is. Not all features work as expected due to protocol limitations.**

### ⚠️ Application Disclaimer

**ALL APPLICATIONS ARE PROVIDED AT YOUR OWN RISK.** These are experimental reference implementations that may have bugs, incomplete features, or unexpected behavior. Use at your own discretion.

**Known Limitations:**
- You cannot directly set a temperature - you must configure a profile, then activate that profile
- Some UI controls may not work as expected due to protocol constraints
- Apps have not been extensively tested on all platforms

### TUI Application (Terminal UI)

```bash
uv run switch2_tui.py
```

Features:
- Visual device status (temperature, battery, profile, heating state)
- Profile selection (1-5)
- Heat mode selection (Steady/Ascent/Descent)
- Heat/Stop controls
- Cleaning assist
- Privacy panel showing official app data collection

Keyboard shortcuts:
| Key | Action |
|-----|--------|
| `c` | Connect to device |
| `d` | Disconnect |
| `h` | Start heating |
| `s` | Stop heating |
| `1-5` | Select profile |
| `q` | Quit |

### CLI Application

```bash
uv run switch2_control.py
```

Interactive command-line interface:
```
> profile 3     # Select profile 3
> temp 500      # Set temperature to 500°F for current profile
> hold 45       # Set hold time to 45 seconds
> mode steady   # Set to Steady mode (also: ascent, descent)
> heat          # Start heating with current profile
> stop          # Stop heating
> clean         # Start cleaning assist
> haptic on     # Enable haptic feedback
> brightness 75 # Set LED brightness (0-100)
> status        # Show current status
> quit          # Exit
```

### Python Library

Use the `Switch2Controller` class in your own projects:

```python
import asyncio
from switch2_control import Switch2Controller, HeatMode

async def main():
    controller = Switch2Controller()

    # Scan and connect
    devices = await controller.scan()
    if devices:
        await controller.connect(devices[0].address)

        # Configure profile 3 with desired settings
        await controller.set_temperature(500, profile=3)
        await controller.set_hold_time(45, profile=3)
        await controller.set_heat_mode(HeatMode.STEADY, profile=3)

        # Activate profile 3 and start heating
        await controller.set_profile(3)
        await controller.start_heat()

        # Wait for session
        await asyncio.sleep(50)

        await controller.disconnect()

asyncio.run(main())
```

### Web Application

A React + TypeScript web application with Chrome extension for Web Bluetooth support is available in the `web/` directory. See `web/README.md` for details.

## Installation

### Using UV (Recommended)

```bash
# Clone the repository
git clone https://github.com/qwrjqowpjrqwerio-lab/dr-dabber-switch2-custom.git
cd dr-dabber-switch2-custom

# Run apps directly (dependencies auto-install)
uv run switch2_tui.py
```

### Using pip

```bash
# Clone the repository
git clone https://github.com/qwrjqowpjrqwerio-lab/dr-dabber-switch2-custom.git
cd dr-dabber-switch2-custom

# Create virtual environment
python -m venv .venv
source .venv/bin/activate  # On Windows: .venv\Scripts\activate

# Install dependencies
pip install textual bleak

# Run applications
python switch2_tui.py
```

## Requirements

- Python 3.10+
- Bluetooth Low Energy (BLE) support
- macOS, Linux, or Windows

### Platform Notes

**macOS**: You may need to grant Bluetooth permissions to your terminal app (Terminal, iTerm2, etc.) in System Preferences → Privacy & Security → Bluetooth.

**Linux**: You may need to run with `sudo` or configure BlueZ permissions:
```bash
sudo setcap 'cap_net_raw,cap_net_admin+eip' $(readlink -f $(which python))
```

**Windows**: Should work but is untested. You're on your own for platform-specific issues.

## Project Structure

```
dr-dabber-switch2-custom/
├── README.md                    # This file
├── DR_DABBER_SWITCH2_API.md     # Complete protocol documentation
├── LICENSE                      # MIT License
├── switch2_control.py           # CLI controller & Python library
├── switch2_tui.py               # Textual TUI application
├── justfile                     # Just task runner recipes
└── web/                         # Web application & extensions
    ├── src/                     # React + TypeScript web app
    ├── chrome-extension/        # Chrome extension for Web Bluetooth
    └── src-tauri/              # Tauri desktop app wrapper
```

## Contributing

Contributions welcome! Some ideas:

- [ ] Fix Bugs
- [ ] Add Features
- [ ] Firmware analysis
- [ ] Additional platform support

## Disclaimer

This project is for educational and interoperability purposes. The device analyzed is personally owned. This project is not affiliated with or endorsed by Dr. Dabber.

Use at your own risk. Improper use of heating devices can be dangerous.

## License

MIT License - see LICENSE file for details.
