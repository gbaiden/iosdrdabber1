//! Native Bluetooth LE for the desktop app (Windows and macOS), on btleplug.
//!
//! This is deliberately shaped like the Capacitor BluetoothLe plugin the phone
//! apps use, so `src/services/ble-tauri.ts` can stand in for it and
//! `bluetooth-capacitor.ts` runs unchanged on desktop:
//!
//! * scanning reports every advertisement as it arrives (`ble:scan`), so "the
//!   saved rig is advertising right now" means what it says. btleplug's
//!   `peripherals()` list also holds devices seen earlier that may be off, so
//!   it is never used for that.
//! * one GATT link per device id, notifications pushed as `ble:notify`
//! * a link that drops for any reason is reported once as `ble:disconnected`
//!
//! Nothing in here knows about the rig's protocol.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};

use btleplug::api::{
    Central, CentralEvent, CharPropFlags, Characteristic, Manager as _, Peripheral as _,
    ScanFilter, WriteType,
};
use btleplug::platform::{Adapter, Manager, Peripheral};
use futures::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio::time::timeout;
use uuid::Uuid;

/// Where events go. lib.rs points this at the webview.
pub type Sink = Arc<dyn Fn(&'static str, Value) + Send + Sync>;

const GATT_TIMEOUT: Duration = Duration::from_secs(10);
const DISCOVER_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ScanResult {
    device_id: String,
    name: Option<String>,
    rssi: Option<i16>,
    uuids: Vec<String>,
}

struct Link {
    peripheral: Peripheral,
    pump: JoinHandle<()>,
}

#[derive(Default)]
struct Inner {
    adapter: Option<Adapter>,
    /// Some while a scan is running: the advertised services to report.
    /// Empty means report everything.
    scan_filter: Option<Vec<Uuid>>,
    links: HashMap<String, Link>,
}

#[derive(Clone)]
pub struct Ble {
    inner: Arc<Mutex<Inner>>,
    sink: Sink,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn parse_uuid(s: &str) -> Result<Uuid, String> {
    Uuid::parse_str(s.trim()).map_err(|e| format!("bad uuid {s}: {e}"))
}

impl Ble {
    pub fn new(sink: Sink) -> Self {
        Self { inner: Arc::new(Mutex::new(Inner::default())), sink }
    }

    /// Opens the first Bluetooth adapter and starts listening to it. Safe to
    /// call any number of times.
    pub async fn init(&self) -> Result<(), String> {
        self.adapter().await.map(|_| ())
    }

    async fn adapter(&self) -> Result<Adapter, String> {
        let mut inner = self.inner.lock().await;
        if let Some(a) = &inner.adapter {
            return Ok(a.clone());
        }
        let manager = Manager::new().await.map_err(err)?;
        let adapter = manager
            .adapters()
            .await
            .map_err(err)?
            .into_iter()
            .next()
            .ok_or_else(|| "No Bluetooth adapter found".to_string())?;
        let events = adapter.events().await.map_err(err)?;
        inner.adapter = Some(adapter.clone());
        drop(inner);

        let this = self.clone();
        let a = adapter.clone();
        tokio::spawn(async move {
            let mut events = events;
            while let Some(ev) = events.next().await {
                this.on_event(&a, ev).await;
            }
        });
        Ok(adapter)
    }

    async fn on_event(&self, adapter: &Adapter, ev: CentralEvent) {
        let id = match &ev {
            CentralEvent::DeviceDisconnected(id) => {
                self.drop_link(&id.to_string()).await;
                return;
            }
            CentralEvent::DeviceDiscovered(id)
            | CentralEvent::DeviceUpdated(id)
            | CentralEvent::RssiUpdate { id, .. }
            | CentralEvent::ServicesAdvertisement { id, .. }
            | CentralEvent::ServiceDataAdvertisement { id, .. }
            | CentralEvent::ManufacturerDataAdvertisement { id, .. } => id.clone(),
            _ => return,
        };
        let filter = match &self.inner.lock().await.scan_filter {
            Some(f) => f.clone(),
            None => return,
        };
        let Ok(p) = adapter.peripheral(&id).await else { return };
        let Ok(Some(props)) = p.properties().await else { return };
        if !filter.is_empty() && !props.services.iter().any(|s| filter.contains(s)) {
            return;
        }
        let result = ScanResult {
            device_id: id.to_string(),
            name: props.local_name,
            rssi: props.rssi,
            uuids: props.services.iter().map(|u| u.to_string()).collect(),
        };
        (self.sink)("ble:scan", serde_json::to_value(result).unwrap_or(Value::Null));
    }

    /// Forgets a link and tells the page, once, however it ended.
    async fn drop_link(&self, device_id: &str) {
        let link = self.inner.lock().await.links.remove(device_id);
        if let Some(link) = link {
            link.pump.abort();
            (self.sink)("ble:disconnected", json!({ "deviceId": device_id }));
        }
    }

    /// Reports advertisements from devices offering any of `services` (all
    /// devices when empty) until `stop_scan`.
    pub async fn start_scan(&self, services: Vec<String>) -> Result<(), String> {
        let adapter = self.adapter().await?;
        let filter = services.iter().map(|s| parse_uuid(s)).collect::<Result<Vec<_>, _>>()?;
        self.inner.lock().await.scan_filter = Some(filter);
        // Unfiltered at the OS level and filtered in on_event instead: some
        // rigs leave the service out of part of their advertising packets.
        if let Err(e) = adapter.start_scan(ScanFilter::default()).await {
            self.inner.lock().await.scan_filter = None;
            return Err(err(e));
        }
        Ok(())
    }

    pub async fn stop_scan(&self) -> Result<(), String> {
        let was = self.inner.lock().await.scan_filter.take();
        if was.is_some() {
            if let Ok(adapter) = self.adapter().await {
                let _ = adapter.stop_scan().await;
            }
        }
        Ok(())
    }

    async fn find(&self, adapter: &Adapter, device_id: &str) -> Option<Peripheral> {
        adapter
            .peripherals()
            .await
            .ok()?
            .into_iter()
            .find(|p| p.id().to_string().eq_ignore_ascii_case(device_id))
    }

    /// Connects, discovers services and starts passing notifications on.
    pub async fn connect(&self, device_id: String, timeout_ms: u64) -> Result<(), String> {
        let adapter = self.adapter().await?;
        let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(1000));

        if self.inner.lock().await.links.contains_key(&device_id) {
            return Ok(());
        }

        // A device this adapter hasn't seen since the app started has to be
        // seen once before the OS will connect to it.
        let mut peripheral = self.find(&adapter, &device_id).await;
        if peripheral.is_none() {
            let we_scan = self.inner.lock().await.scan_filter.is_none();
            if we_scan {
                let _ = adapter.start_scan(ScanFilter::default()).await;
            }
            while peripheral.is_none() && Instant::now() < deadline {
                tokio::time::sleep(Duration::from_millis(200)).await;
                peripheral = self.find(&adapter, &device_id).await;
            }
            if we_scan && self.inner.lock().await.scan_filter.is_none() {
                let _ = adapter.stop_scan().await;
            }
        }
        let p = peripheral.ok_or_else(|| format!("Device {device_id} not found"))?;

        let left = deadline.saturating_duration_since(Instant::now()).max(Duration::from_secs(1));
        let setup = async {
            match timeout(left, p.connect()).await {
                Ok(r) => r.map_err(err)?,
                Err(_) => return Err("Connection timed out".to_string()),
            }
            match timeout(DISCOVER_TIMEOUT, p.discover_services()).await {
                Ok(r) => r.map_err(err)?,
                Err(_) => return Err("Service discovery timed out".to_string()),
            }
            p.notifications().await.map_err(err)
        };
        let mut stream = match setup.await {
            Ok(s) => s,
            Err(e) => {
                let _ = timeout(GATT_TIMEOUT, p.disconnect()).await;
                return Err(e);
            }
        };

        let sink = self.sink.clone();
        let id = device_id.clone();
        let pump = tokio::spawn(async move {
            while let Some(n) = stream.next().await {
                sink(
                    "ble:notify",
                    json!({
                        "deviceId": id,
                        "service": n.service_uuid.to_string(),
                        "characteristic": n.uuid.to_string(),
                        "value": n.value,
                    }),
                );
            }
        });
        let old = self
            .inner
            .lock()
            .await
            .links
            .insert(device_id, Link { peripheral: p, pump });
        if let Some(old) = old {
            old.pump.abort();
        }
        Ok(())
    }

    pub async fn disconnect(&self, device_id: String) -> Result<(), String> {
        let p = self
            .inner
            .lock()
            .await
            .links
            .get(&device_id)
            .map(|l| l.peripheral.clone());
        if let Some(p) = p {
            let _ = timeout(GATT_TIMEOUT, p.disconnect()).await;
        } else if let Ok(adapter) = self.adapter().await {
            // Connected by an attempt the page gave up on: still let go.
            if let Some(p) = self.find(&adapter, &device_id).await {
                if p.is_connected().await.unwrap_or(false) {
                    let _ = timeout(GATT_TIMEOUT, p.disconnect()).await;
                }
            }
        }
        // Windows doesn't always report a disconnect we asked for.
        self.drop_link(&device_id).await;
        Ok(())
    }

    async fn characteristic(
        &self,
        device_id: &str,
        service: &str,
        characteristic: &str,
    ) -> Result<(Peripheral, Characteristic), String> {
        let service = parse_uuid(service)?;
        let uuid = parse_uuid(characteristic)?;
        let p = self
            .inner
            .lock()
            .await
            .links
            .get(device_id)
            .map(|l| l.peripheral.clone())
            .ok_or_else(|| "Not connected".to_string())?;
        let chars: BTreeSet<Characteristic> = p.characteristics();
        let c = chars
            .into_iter()
            .find(|c| c.uuid == uuid && c.service_uuid == service)
            .ok_or_else(|| format!("Characteristic {uuid} not found in service {service}"))?;
        Ok((p, c))
    }

    pub async fn write(
        &self,
        device_id: String,
        service: String,
        characteristic: String,
        value: Vec<u8>,
    ) -> Result<(), String> {
        let (p, c) = self.characteristic(&device_id, &service, &characteristic).await?;
        // Same as the phones: acknowledged writes when the rig offers them.
        let kind = if c.properties.contains(CharPropFlags::WRITE) {
            WriteType::WithResponse
        } else {
            WriteType::WithoutResponse
        };
        match timeout(GATT_TIMEOUT, p.write(&c, &value, kind)).await {
            Ok(r) => r.map_err(err),
            Err(_) => Err("Write timed out".into()),
        }
    }

    pub async fn read(
        &self,
        device_id: String,
        service: String,
        characteristic: String,
    ) -> Result<Vec<u8>, String> {
        let (p, c) = self.characteristic(&device_id, &service, &characteristic).await?;
        match timeout(GATT_TIMEOUT, p.read(&c)).await {
            Ok(r) => r.map_err(err),
            Err(_) => Err("Read timed out".into()),
        }
    }

    pub async fn start_notifications(
        &self,
        device_id: String,
        service: String,
        characteristic: String,
    ) -> Result<(), String> {
        let (p, c) = self.characteristic(&device_id, &service, &characteristic).await?;
        match timeout(GATT_TIMEOUT, p.subscribe(&c)).await {
            Ok(r) => r.map_err(err),
            Err(_) => Err("Subscribe timed out".into()),
        }
    }

    pub async fn stop_notifications(
        &self,
        device_id: String,
        service: String,
        characteristic: String,
    ) -> Result<(), String> {
        let (p, c) = self.characteristic(&device_id, &service, &characteristic).await?;
        match timeout(GATT_TIMEOUT, p.unsubscribe(&c)).await {
            Ok(r) => r.map_err(err),
            Err(_) => Err("Unsubscribe timed out".into()),
        }
    }
}
