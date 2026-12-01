param(
  [string]$Url="", [string]$Text="", [string]$Targets="", [string]$Texts="",
  [string]$Accounts=".\hits.txt", [string]$PoolFile=".\proxies.txt",
  [int]$Need=1, [int]$PerIp=6, [int]$Workers=1, [string]$Root=""
)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repo
$runner=Join-Path $repo 'runner\post-review.js'
if(-not (Test-Path $runner)){throw "thiếu runner/post-review.js"}
if(-not $Root){$Root=Join-Path $repo ('runs\stuff-'+(Get-Date -Format 'yyyyMMdd-HHmmss'))}
New-Item -ItemType Directory -Force $Root | Out-Null

# target
$tgt=@()
if($Url){
  if($Url -notmatch '/biz/([A-Za-z0-9_-]+)'){throw "URL không phải /biz/<alias>"}
  $alias=$Matches[1]; $tgt+= [pscustomobject]@{alias=$alias;need=$Need;name=''}
}elseif($Targets){
  $tgt=@(Import-Csv $Targets | ForEach-Object {[pscustomobject]@{alias=$_.alias;need=[int]$_.need;name=$_.name}})
}else{throw "cần -Url hoặc -Targets"}
$pool=@(Get-Content $PoolFile | Where-Object {$_ -match ':'} | ForEach-Object {$i=$_.IndexOf(':');[pscustomobject]@{u=$_.Substring(0,$i);p=$_.Substring($i+1)}})
$accs=@(Get-Content $Accounts | Where-Object {$_ -match ':'} | ForEach-Object {$i=$_.IndexOf(':');[pscustomobject]@{e=$_.Substring(0,$i);p=$_.Substring($i+1)}})
if($pool.Count -lt 1 -or $accs.Count -lt 1){throw "thiếu proxy hoặc account"}
$t0=Get-Date

function Gate($acc,$sess){
  $cred="$($acc.u)-sessid-$sess-sesstime-1800";$auth="$cred`:$($acc.p)"
  $ip=(curl.exe -s --max-time 30 -x pr.oxylabs.io:7777 -U $auth https://ip.oxylabs.io/location | ConvertFrom-Json).ip
  $code=(curl.exe -s -o NUL -w '%{http_code}' --max-time 40 -x pr.oxylabs.io:7777 -U $auth https://www.yelp.com/login/) -join ''
  if(-not $code){$code='000'}
  [pscustomobject]@{cred=$cred;ip=$ip;code=$code}
}

# resolve encid
foreach($t in $tgt){
  if($t.PSObject.Properties.Name -contains 'encid' -and $t.encid){continue}
  $b='[{"operationName":"NotRecommendedReviewsPageData","variables":{"businessEncidOrAlias":"'+$t.alias+'","nrrFirst":1,"nrrAfter":null,"removedFirst":1,"removedAfter":null},"extensions":{"operationType":"query","documentId":"b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e"}}]'
  $f=Join-Path $Root 'nrr.json';[IO.File]::WriteAllText($f,$b)
  $r=(curl.exe -s --max-time 45 -x pr.oxylabs.io:7777 -U "$($pool[0].u):$($pool[0].p)" -H 'content-type: application/json' -H 'x-apollo-operation-name: NotRecommendedReviewsPageData' -H 'origin: https://www.yelp.com' -H 'referer: https://www.yelp.com/' --data-binary "@$f" https://www.yelp.com/gql/batch) -join ''
  $bx=($r|ConvertFrom-Json)[0].data.businessByEncidOrAlias
  if(-not $bx -or -not $bx.encid){throw "không resolve được $($t.alias)"}
  $t | Add-Member encid $bx.encid -Force; $t | Add-Member name $bx.name -Force
  if($bx.name -and $t.name -and $bx.name -notlike "*$($t.name)*"){Write-Output "WARN tên lệch: $($bx.name) vs $($t.name)"}
}

# texts
$rt=@()
if($Text){foreach($t in $tgt){for($k=0;$k -lt $t.need;$k++){$rt+=[pscustomobject]@{alias=$t.alias;rating=5;text=$Text}}}}
else{
  $all=@(Get-Content -Encoding UTF8 $Texts | ForEach-Object {$_|ConvertFrom-Json})
  foreach($t in $tgt){$pick=@($all|Where-Object {$_.alias -eq $t.alias -or $_.target -eq $t.alias}|Select-Object -First $t.need);$rt+=$pick}
}
$jobs=@();$ai=0;$used=@{}
foreach($t in $tgt){
  $ttexts=@($rt|Where-Object {$_.alias -eq $t.alias})
  for($k=0;$k -lt [Math]::Min($t.need,$ttexts.Count);$k++){
    do{$a=$accs[$ai % $accs.Count];$ai++}while($used.ContainsKey($a.e) -and $used.Count -lt $accs.Count)
    $used[$a.e]=$true
    $jobs+=[pscustomobject]@{key=('{0}#{1}#{2}' -f $t.alias,$k,$a.e);alias=$t.alias;encid=$t.encid;rating=$ttexts[$k].rating;text=$ttexts[$k].text;email=$a.e;pass=$a.p;attempts=0}
  }
}
$queue=New-Object System.Collections.Queue
for($i=0;$i -lt $jobs.Count;$i+=$PerIp){$c=@($jobs|Select-Object -Skip $i -First $PerIp);$p=Join-Path $Root ('job{0:d2}.jsonl' -f [int]($i/$PerIp));$s=(($c|ForEach-Object{$_|ConvertTo-Json -Compress}) -join "`n");[IO.File]::WriteAllText($p,$s,(New-Object System.Text.UTF8Encoding($false)));$queue.Enqueue($p)}
$pi=0;$bid=0;$retryN=0
while($queue.Count -gt 0){
  $jobFile=$queue.Dequeue();$acc=$null
  while($pi -lt $pool.Count){$g=Gate $pool[$pi] $([guid]::NewGuid().ToString('N').Substring(0,8));$pi++;Write-Output ("gate {0} ip={1} {2}" -f $pool[$pi-1].u,$g.ip,$g.code);if($g.code -eq '200'){$acc=$g;break}}
  if(-not $acc){$queue.Enqueue($jobFile);break}
  $out=Join-Path $Root ("w{0:d2}.jsonl" -f $bid)
  $env:PU=$acc.cred;$env:PW=$pool[$pi-1].p;$env:JOBS=$jobFile;$env:OUT=$out;$env:BID="$bid";$env:MAXT='900000'
  $log=Join-Path $Root ("w{0:d2}.log" -f $bid)
  $p=Start-Process node -ArgumentList ('"{0}"' -f $runner) -WindowStyle Hidden -RedirectStandardOutput $log -PassThru
  $p.WaitForExit(900000)|Out-Null
  Get-ChildItem $env:TEMP -Directory -Filter cdp-* | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  $done=@(Get-Content $out -ErrorAction SilentlyContinue|ForEach-Object{$_|ConvertFrom-Json}|Where-Object{$_.ev -in @('created','already_reviewed','needs_email','create_error','login_fail')})
  $n=@($done).Count
  $all=@(Get-Content $jobFile|ForEach-Object{$_|ConvertFrom-Json})
  $seen=@{};$done|ForEach-Object{$seen[$_.job]=$true}
  foreach($j in $all){
    $d=@($done|Where-Object{$_.job -eq $j.key})
    $linkRetry=($d.Count -gt 0 -and $d[0].ev -eq 'needs_email' -and [int]$d[0].attempts -lt 2)
    if($seen[$j.key] -and -not $linkRetry){continue}
    if($linkRetry){$j.attempts=[int]$d[0].attempts+1}
    $retryN++;$f=Join-Path $Root ('r{0:d3}.jsonl' -f $retryN);$s=($j|ConvertTo-Json -Compress);[IO.File]::WriteAllText($f,$s,(New-Object System.Text.UTF8Encoding($false)));$queue.Enqueue($f)
  }
  $bid++
}
$missed=Join-Path $Root 'missed.jsonl'
if($queue.Count -gt 0){foreach($q in $queue){Get-Content $q|Add-Content $missed}}
$recs=@(Get-ChildItem $Root -Filter 'w*.jsonl'|ForEach-Object{Get-Content $_.FullName|ForEach-Object{$_|ConvertFrom-Json}})
$rep=@{
  total=$jobs.Count
  created=@($recs|Where-Object{$_.ev -eq 'created'}).Count
  already=@($recs|Where-Object{$_.code -eq 'CANNOT_CREATE_REVIEW_UPDATE'}).Count
  needs_email=@($recs|Where-Object{$_.ev -eq 'needs_email'}).Count
  failed=@($recs|Where-Object{$_.ev -eq 'login_fail' -or $_.ev -eq 'create_error'}).Count
  missed=if(Test-Path $missed){@(Get-Content $missed).Count}else{0}
  wall_s=[math]::Round(((Get-Date)-$t0).TotalSeconds)
}
$rep|ConvertTo-Json|Set-Content (Join-Path $Root 'report.json')
Write-Output ("DONE jobs={0} created={1} missed={2}" -f $jobs.Count,$rep.created,$rep.missed)
Start-Sleep -Seconds 300
& (Join-Path $PSScriptRoot 'verify-stuff.ps1') -RunDir $Root
$vf=Join-Path $Root 'verify.jsonl'
if(Test-Path $vf){
  $v=@(Get-Content $vf|ForEach-Object{$_|ConvertFrom-Json})
  $rep.recommended=@($v|Where-Object{$_.state -eq 'recommended'}).Count
  $rep.filtered=@($v|Where-Object{$_.state -eq 'filtered'}).Count
  $rep.removed=@($v|Where-Object{$_.state -eq 'removed'}).Count
  $rep|ConvertTo-Json|Set-Content (Join-Path $Root 'report.json')
  Write-Output ("VERIFY recommended={0} filtered={1} removed={2}" -f $rep.recommended,$rep.filtered,$rep.removed)
}
