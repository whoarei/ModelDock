#requires -Version 7.0
# Usage: ./scripts/run-hidden.ps1 uv run --locked pytest
# Use the executable directly, e.g. node node_modules/@playwright/test/cli.js test
# (shell scripts such as npm.cmd require a shell).
if ($args.Count -lt 1) { throw '请提供要运行的程序' }
$program = Get-Command -Name $args[0] -CommandType Application -ErrorAction Stop |
    Select-Object -First 1
$options = [System.Diagnostics.ProcessStartInfo]::new()
$options.FileName = $program.Source
$options.WorkingDirectory = (Get-Location).ProviderPath
$options.UseShellExecute = $false
$options.CreateNoWindow = $true
$options.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
$options.RedirectStandardOutput = $true
$options.RedirectStandardError = $true
foreach ($argument in ($args | Select-Object -Skip 1)) {
    $options.ArgumentList.Add([string]$argument)
}
$child = [System.Diagnostics.Process]::Start($options)
try {
    $stdout = $child.StandardOutput.ReadToEndAsync()
    $stderr = $child.StandardError.ReadToEndAsync()
    $child.WaitForExit()
    $outText = $stdout.GetAwaiter().GetResult()
    $errText = $stderr.GetAwaiter().GetResult()
    if ($outText) { Write-Output $outText }
    if ($errText) { Write-Output $errText }
    exit $child.ExitCode
} finally {
    $child.Dispose()
}
