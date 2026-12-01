param([Parameter(Mandatory=$true)][string]$RunDir)
$rows=Get-ChildItem $RunDir -Recurse -Filter 'w*.jsonl' | ForEach-Object {Get-Content $_.FullName|ForEach-Object{$_|ConvertFrom-Json}} | Where-Object {$_.ev -eq 'created'}
$out=Join-Path $RunDir 'verify.jsonl'
New-Item -ItemType File -Force $out | Out-Null
if(-not $rows){Write-Output 'recommended=0 (no created rows)'; exit}
$byAlias=$rows|Group-Object alias
foreach($g in $byAlias){
  $enc=($g.Group.encid)-join ','
  $b='[{"operationName":"NotRecommendedReviewsPageData","variables":{"businessEncidOrAlias":"'+$g.Name+'","nrrFirst":100,"nrrAfter":null,"removedFirst":100,"removedAfter":null},"extensions":{"operationType":"query","documentId":"b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e"}}]'
  $f=Join-Path $RunDir 'nrr-v.json';[IO.File]::WriteAllText($f,$b)
  $r=(curl.exe -s --max-time 60 -H 'content-type: application/json' -H 'x-apollo-operation-name: NotRecommendedReviewsPageData' -H 'origin: https://www.yelp.com' -H 'referer: https://www.yelp.com/' --data-binary "@$f" https://www.yelp.com/gql/batch) -join ''
  $bx=($r|ConvertFrom-Json)[0].data.businessByEncidOrAlias
  $nr=@($bx.notRecommendedReviews.edges|ForEach-Object{$_.node.encid})
  $rm=@($bx.adminRemovedReviews.edges|ForEach-Object{$_.node.encid})
  foreach($e in $g.Group){
    $state=if($rm -contains $e.encid){'removed'}elseif($nr -contains $e.encid){'filtered'}else{'recommended'}
    [pscustomobject]@{encid=$e.encid;alias=$e.alias;email=$e.email;state=$state;ts=(Get-Date).ToString('s')}|ConvertTo-Json -Compress|Add-Content $out
  }
}
$all=Get-Content $out|Where-Object{$_.Trim()}|ForEach-Object{$_|ConvertFrom-Json}
$all|Group-Object state|ForEach-Object{"{0}={1}" -f $_.Name,$_.Count}
