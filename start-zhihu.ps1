param([switch]$ForgetSavedKeys)

$ErrorActionPreference = 'Stop'
$server = $null
$secretNames = 'ZHIHU_ACCESS_SECRET','LLM_API_KEY'
$credentialFolder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Gouchen\credentials'
function Get-LocalSetting([string]$Name) {
    foreach ($scope in 'Process','User','Machine') {
        $value = [Environment]::GetEnvironmentVariable($Name,$scope)
        if (-not [string]::IsNullOrWhiteSpace($value)) { return $value.Trim() }
    }
}
function Get-LaunchSecret([string]$Name,[string]$Prompt) {
    $environmentValue = Get-LocalSetting $Name
    if ($environmentValue) { return $environmentValue }

    $file = Join-Path $credentialFolder "$Name.dpapi"
    if ([IO.File]::Exists($file)) {
        try {
            $saved = ConvertTo-SecureString -String ([IO.File]::ReadAllText($file))
            try {
                $value = [Net.NetworkCredential]::new('', $saved).Password.Trim()
                if ($value) { return $value }
            } finally { $saved.Dispose() }
        } catch {
            Write-Host '此 Windows 账户无法读取已保存的凭证，请重新输入。' -ForegroundColor Yellow
        }
    }

    $secure = Read-Host $Prompt -AsSecureString
    try {
        $value = [Net.NetworkCredential]::new('', $secure).Password.Trim()
        if ($value -and (Read-Host '用 Windows 加密记住此密钥？输入 Y 保存，直接回车仅本次使用') -match '^[Yy]$') {
            try {
                [void][IO.Directory]::CreateDirectory($credentialFolder)
                [IO.File]::WriteAllText($file,(ConvertFrom-SecureString -SecureString $secure))
                Write-Host '已加密保存到当前 Windows 账户。'
            } catch {
                Write-Host '加密保存失败，将仅用于本次启动。' -ForegroundColor Yellow
            }
        }
        return $value
    } finally { $secure.Dispose() }
}
$start = $null
try {
    if ($ForgetSavedKeys) {
        foreach ($name in $secretNames) {
            [IO.File]::Delete((Join-Path $credentialFolder "$name.dpapi"))
        }
        Write-Host '已清除启动器记住的凭证。'
        return
    }
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $node) { throw '找不到 Node.js。请先安装 Node.js 22 或更高版本。' }

    Write-Host '钩沉 · 知乎搜索与证据审计' -ForegroundColor Cyan
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $node.Source
    $start.Arguments = 'server.js'
    $start.WorkingDirectory = $PSScriptRoot
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true

    $zhihu = Get-LaunchSecret 'ZHIHU_ACCESS_SECRET' '知乎 Access Secret（输入会遮盖，直接回车可试用示例）'
    if ($zhihu) {
        $start.EnvironmentVariables['ZHIHU_ACCESS_SECRET'] = $zhihu
    } else {
        $start.EnvironmentVariables.Remove('ZHIHU_ACCESS_SECRET')
        Write-Host '未输入知乎凭证，将以示例模式启动。'
    }
    $zhihu = $null

    $llm = Get-LaunchSecret 'LLM_API_KEY' '模型 LLM_API_KEY（输入会遮盖，直接回车跳过）'
    if ($llm) {
        $start.EnvironmentVariables['LLM_API_KEY'] = $llm
        foreach ($name in 'LLM_BASE_URL','LLM_MODEL') {
            $value = Get-LocalSetting $name
            if ($value) { $start.EnvironmentVariables[$name] = $value }
        }
        $llm = $null
        Write-Host '已加载模型凭证。'
    } else {
        $start.EnvironmentVariables.Remove('LLM_API_KEY')
        Write-Host '未输入模型凭证，将使用规则降级模式（rule_fallback）。'
    }

    try { $server = [Diagnostics.Process]::Start($start) }
    finally { foreach ($name in $secretNames) { $start.EnvironmentVariables.Remove($name) } }
    $line = $server.StandardOutput.ReadLineAsync()
    if (-not $line.Wait(8000) -or $line.Result -notmatch '(http://127\.0\.0\.1:[1-9][0-9]{0,4})$') {
        throw '本地服务未能启动。'
    }
    $address = $Matches[1]
    Write-Host "已启动 $address" -ForegroundColor Green
    try { Start-Process -FilePath $address }
    catch { Write-Host '请在浏览器打开上方地址。' }
    Write-Host '在网页里输入问题后点「检索」，才会检查知乎额度并请求搜索。'
    [void](Read-Host '使用完毕后，回到此窗口按回车停止服务')
} catch {
    # 除预先定义的提示外，不输出异常详情或进程配置。
    if ($_.Exception.Message -in @('找不到 Node.js。请先安装 Node.js 22 或更高版本。','本地服务未能启动。')) {
        Write-Host $_.Exception.Message -ForegroundColor Red
    } else {
        Write-Host '启动失败。请确认 Node.js 可用，并从项目目录双击启动。' -ForegroundColor Red
    }
    [void](Read-Host '按回车关闭')
    exit 1
} finally {
    if ($start) { foreach ($name in $secretNames) { $start.EnvironmentVariables.Remove($name) } }
    if ($server) {
        if (-not $server.HasExited) { $server.Kill(); $server.WaitForExit() }
        $server.Dispose()
    }
}
