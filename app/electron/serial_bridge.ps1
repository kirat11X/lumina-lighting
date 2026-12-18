param(
  [Parameter(Mandatory = $true)]
  [string]$Port,
  [int]$Baud = 9600
)

$ErrorActionPreference = 'Stop'

$serial = $null
try {
  $serial = New-Object System.IO.Ports.SerialPort
  $serial.PortName = $Port
  $serial.BaudRate = $Baud
  $serial.Parity = [System.IO.Ports.Parity]::None
  $serial.DataBits = 8
  $serial.StopBits = [System.IO.Ports.StopBits]::One
  $serial.Handshake = [System.IO.Ports.Handshake]::None
  $serial.Encoding = [System.Text.Encoding]::UTF8
  $serial.NewLine = "`n"
  $serial.ReadTimeout = 40
  $serial.WriteTimeout = 1200
  # Keep DtrEnable false for HC-05 Bluetooth COM ports so Windows SPP doesn't stall;
  # enable DTR for 115200 baud Arduino USB serial ports.
  $serial.DtrEnable = ($Baud -eq 115200)
  $serial.RtsEnable = $false

  $serial.Open()
  [Console]::Out.WriteLine("READY:$Port`:$Baud")
  [Console]::Out.Flush()

  $stdinTask = [Console]::In.ReadLineAsync()
  $rxBuf = ""

  while ($serial.IsOpen) {
    $didWork = $false

    # Drain incoming bytes from serial port without blocking stdin
    if ($serial.BytesToRead -gt 0) {
      $didWork = $true
      $chunk = $serial.ReadExisting()
      if ($chunk) {
        $rxBuf += $chunk
        while ($true) {
          $nlIdx = $rxBuf.IndexOf("`n")
          if ($nlIdx -lt 0) { break }
          $line = $rxBuf.Substring(0, $nlIdx).Trim("`r", "`n")
          $rxBuf = $rxBuf.Substring($nlIdx + 1)
          if ($line.Length -gt 0) {
            [Console]::Out.WriteLine("RX:$line")
            [Console]::Out.Flush()
          }
        }
      }
    }

    # Process outgoing commands from stdin
    if ($stdinTask.IsCompleted) {
      $didWork = $true
      $cmdLine = $stdinTask.Result
      if ($null -eq $cmdLine -or $cmdLine -eq 'QUIT') {
        break
      }
      if ($cmdLine.StartsWith('TX:')) {
        $payload = $cmdLine.Substring(3)
        $serial.WriteLine($payload)
      }
      $stdinTask = [Console]::In.ReadLineAsync()
    }

    if (-not $didWork) {
      Start-Sleep -Milliseconds 15
    }
  }
} catch {
  $msg = $_.Exception.Message -replace "`r|`n", " "
  [Console]::Out.WriteLine("ERR:$msg")
  [Console]::Out.Flush()
  exit 1
} finally {
  if ($serial -ne $null) {
    try {
      if ($serial.IsOpen) { $serial.Close() }
      $serial.Dispose()
    } catch {}
  }
}
