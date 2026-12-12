$ErrorActionPreference = 'SilentlyContinue'

function Stop-Tree([int]$ProcessId) {
    & taskkill /PID $ProcessId /T /F 2>$null | Out-Null
}

# Player and GPT-SoVITS processes (including the cmd windows that wrap them)
Get-CimInstance Win32_Process |
    Where-Object { $_.CommandLine -match 'tsx src/cli\.ts serve|api_v2\.py' } |
    ForEach-Object {
        Write-Host ("  stopping PID {0} ({1})" -f $_.ProcessId, $_.Name)
        Stop-Tree $_.ProcessId
    }

# Anything still listening on the service ports
foreach ($port in 3001, 9880) {
    Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique |
        ForEach-Object {
            Write-Host ("  stopping listener on port {0} (PID {1})" -f $port, $_)
            Stop-Tree $_
        }
}

# Ollama (port 11434) is intentionally left running.
