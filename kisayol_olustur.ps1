# Notlarım için masaüstü kısayolu oluşturur.
# İsteğe bağlı:  -Baslangic  parametresiyle Windows açılışında otomatik başlatma kısayolu da ekler
# (hatırlatıcıların bilgisayar yeniden başladıktan sonra da çalışması için önerilir).
param([switch]$Baslangic)

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$py = (Get-Command python -ErrorAction Stop).Source
$pyw = Join-Path (Split-Path $py) 'pythonw.exe'
if (-not (Test-Path $pyw)) { $pyw = (Get-Command pythonw -ErrorAction Stop).Source }
$script = Join-Path $here 'Notlarim.pyw'
$icon = Join-Path $here 'static\notlarim.ico'

function New-Shortcut($path) {
    $ws = New-Object -ComObject WScript.Shell
    $s = $ws.CreateShortcut($path)
    $s.TargetPath = $pyw
    $s.Arguments = '"' + $script + '"'
    $s.WorkingDirectory = $here
    $s.Description = 'Notlarım - not alma uygulaması'
    if (Test-Path $icon) { $s.IconLocation = $icon }
    $s.Save()
    Write-Host "Kısayol oluşturuldu: $path"
}

$desktop = [Environment]::GetFolderPath('Desktop')
New-Shortcut (Join-Path $desktop 'Notlarım.lnk')

if ($Baslangic) {
    $startup = [Environment]::GetFolderPath('Startup')
    $ws = New-Object -ComObject WScript.Shell
    $s = $ws.CreateShortcut((Join-Path $startup 'Notlarım (arka plan).lnk'))
    $s.TargetPath = $pyw
    $s.Arguments = '"' + $script + '" --no-browser'
    $s.WorkingDirectory = $here
    $s.Description = 'Notlarım hatırlatıcıları için arka planda başlatır'
    if (Test-Path $icon) { $s.IconLocation = $icon }
    $s.Save()
    Write-Host "Windows açılışında arka planda başlatma eklendi: $startup"
}
