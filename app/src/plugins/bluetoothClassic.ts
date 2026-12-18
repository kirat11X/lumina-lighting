import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface PairedBluetoothDevice {
  name: string;
  address: string;
}

export interface BluetoothClassicPlugin {
  listPairedDevices(): Promise<{ devices: PairedBluetoothDevice[] }>;
  connect(options: { address: string }): Promise<{
    connected: boolean;
    name?: string;
    address?: string;
  }>;
  disconnect(): Promise<void>;
  write(options: { data: string }): Promise<void>;
  isConnected(): Promise<{ connected: boolean }>;
  addListener(
    eventName: 'serialData',
    listenerFunc: (event: { line: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'connectionLost',
    listenerFunc: () => void
  ): Promise<PluginListenerHandle>;
}

export const BluetoothClassic = registerPlugin<BluetoothClassicPlugin>('BluetoothClassic');
