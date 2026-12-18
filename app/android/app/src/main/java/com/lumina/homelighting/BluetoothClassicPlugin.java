package com.lumina.homelighting;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(
    name = "BluetoothClassic",
    permissions = {
        @Permission(
            alias = "bluetooth",
            strings = {
                Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.BLUETOOTH_SCAN
            }
        )
    }
)
public class BluetoothClassicPlugin extends Plugin {

    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Object lock = new Object();

    private BluetoothSocket socket;
    private OutputStream outputStream;
    private volatile boolean running = false;

    private BluetoothAdapter getAdapter() {
        Context ctx = getContext();
        if (ctx == null) return null;
        BluetoothManager mgr = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
        if (mgr != null && mgr.getAdapter() != null) {
            return mgr.getAdapter();
        }
        return BluetoothAdapter.getDefaultAdapter();
    }

    private boolean hasBluetoothConnectPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return true;
        }
        Context ctx = getContext();
        return ctx != null &&
            ActivityCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void listPairedDevices(PluginCall call) {
        if (!hasBluetoothConnectPermission()) {
            requestPermissionForAlias("bluetooth", call, "listPairedPermsCallback");
            return;
        }
        doListPairedDevices(call);
    }

    @PermissionCallback
    private void listPairedPermsCallback(PluginCall call) {
        if (hasBluetoothConnectPermission() || getPermissionState("bluetooth") == PermissionState.GRANTED) {
            doListPairedDevices(call);
        } else {
            call.reject("Bluetooth permission is required to list paired HC-05 devices.");
        }
    }

    @SuppressLint("MissingPermission")
    private void doListPairedDevices(PluginCall call) {
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null) {
            call.reject("Bluetooth is not supported on this device.");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("Bluetooth is turned off. Please enable Bluetooth and pair your HC-05 first.");
            return;
        }

        Set<BluetoothDevice> bonded = adapter.getBondedDevices();
        List<BluetoothDevice> list = new ArrayList<>();
        if (bonded != null) {
            list.addAll(bonded);
        }

        // Prioritize HC-05 / HC-06 / Lumina modules at the top of the list
        Collections.sort(list, new Comparator<BluetoothDevice>() {
            @Override
            public int compare(BluetoothDevice a, BluetoothDevice b) {
                int pa = scoreName(a.getName());
                int pb = scoreName(b.getName());
                if (pa != pb) return Integer.compare(pb, pa);
                String na = a.getName() != null ? a.getName() : "";
                String nb = b.getName() != null ? b.getName() : "";
                return na.compareToIgnoreCase(nb);
            }

            private int scoreName(String n) {
                if (n == null) return 0;
                String u = n.toUpperCase();
                if (u.contains("HC-05") || u.contains("HC05") || u.contains("HC-06") || u.contains("LUMINA")) return 3;
                if (u.contains("ARDUINO") || u.contains("BT") || u.contains("SPP")) return 2;
                return 1;
            }
        });

        JSArray devices = new JSArray();
        for (BluetoothDevice d : list) {
            JSObject item = new JSObject();
            item.put("name", d.getName() != null ? d.getName() : "Bluetooth Device");
            item.put("address", d.getAddress());
            devices.put(item);
        }

        JSObject ret = new JSObject();
        ret.put("devices", devices);
        call.resolve(ret);
    }

    @PluginMethod
    public void connect(PluginCall call) {
        if (!hasBluetoothConnectPermission()) {
            requestPermissionForAlias("bluetooth", call, "connectPermsCallback");
            return;
        }
        doConnect(call);
    }

    @PermissionCallback
    private void connectPermsCallback(PluginCall call) {
        if (hasBluetoothConnectPermission() || getPermissionState("bluetooth") == PermissionState.GRANTED) {
            doConnect(call);
        } else {
            call.reject("Bluetooth permission is required to connect to HC-05.");
        }
    }

    @SuppressLint("MissingPermission")
    private void doConnect(PluginCall call) {
        String address = call.getString("address", "");
        if (address == null || address.trim().isEmpty()) {
            call.reject("Bluetooth MAC address is required.");
            return;
        }

        BluetoothAdapter adapter = getAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("Bluetooth is off or unavailable.");
            return;
        }

        executor.execute(() -> {
            closeInternal(false);
            try {
                if (adapter.isDiscovering()) {
                    try {
                        adapter.cancelDiscovery();
                    } catch (SecurityException ignored) {}
                }

                BluetoothDevice device = adapter.getRemoteDevice(address.trim());
                BluetoothSocket tmpSocket = null;
                try {
                    tmpSocket = device.createRfcommSocketToServiceRecord(SPP_UUID);
                    tmpSocket.connect();
                } catch (IOException secureErr) {
                    if (tmpSocket != null) {
                        try { tmpSocket.close(); } catch (IOException ignored) {}
                    }
                    // Fallback to insecure RFCOMM socket (common requirement on HC-05 / BC417 modules)
                    tmpSocket = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID);
                    tmpSocket.connect();
                }

                InputStream in = tmpSocket.getInputStream();
                OutputStream out = tmpSocket.getOutputStream();

                synchronized (lock) {
                    socket = tmpSocket;
                    outputStream = out;
                    running = true;
                }

                startReaderLoop(in);

                JSObject ret = new JSObject();
                ret.put("connected", true);
                ret.put("name", device.getName() != null ? device.getName() : "HC-05");
                ret.put("address", device.getAddress());
                call.resolve(ret);
            } catch (Exception e) {
                closeInternal(false);
                call.reject("Failed to connect to HC-05 (" + address + "): " + e.getMessage());
            }
        });
    }

    private void startReaderLoop(InputStream in) {
        executor.execute(() -> {
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
                String line;
                while (running && (line = reader.readLine()) != null) {
                    String trimmed = line.trim();
                    if (!trimmed.isEmpty()) {
                        JSObject event = new JSObject();
                        event.put("line", trimmed);
                        notifyListeners("serialData", event);
                    }
                }
            } catch (IOException ignored) {
                // Socket closed or HC-05 disconnected
            } finally {
                boolean wasRunning = running;
                closeInternal(false);
                if (wasRunning) {
                    notifyListeners("connectionLost", new JSObject());
                }
            }
        });
    }

    @PluginMethod
    public void write(PluginCall call) {
        String data = call.getString("data");
        if (data == null) {
            call.reject("Missing data payload.");
            return;
        }
        executor.execute(() -> {
            synchronized (lock) {
                if (outputStream == null || socket == null || !socket.isConnected()) {
                    call.reject("Not connected to a Bluetooth Classic device.");
                    return;
                }
                try {
                    outputStream.write(data.getBytes(StandardCharsets.UTF_8));
                    outputStream.flush();
                    call.resolve();
                } catch (IOException e) {
                    closeInternal(true);
                    call.reject("Bluetooth write failed: " + e.getMessage());
                }
            }
        });
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        executor.execute(() -> {
            closeInternal(false);
            call.resolve();
        });
    }

    @PluginMethod
    public void isConnected(PluginCall call) {
        JSObject ret = new JSObject();
        synchronized (lock) {
            ret.put("connected", running && socket != null && socket.isConnected());
        }
        call.resolve(ret);
    }

    private void closeInternal(boolean emitLost) {
        running = false;
        synchronized (lock) {
            if (outputStream != null) {
                try { outputStream.close(); } catch (IOException ignored) {}
                outputStream = null;
            }
            if (socket != null) {
                try { socket.close(); } catch (IOException ignored) {}
                socket = null;
            }
        }
        if (emitLost) {
            notifyListeners("connectionLost", new JSObject());
        }
    }

    @Override
    protected void handleOnDestroy() {
        closeInternal(false);
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
