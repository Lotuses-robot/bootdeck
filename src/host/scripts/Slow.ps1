Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function ConvertTo-ScXmlText {
  param([AllowNull()][object]$Value)
  if ($null -eq $Value) { return $null }
  return [string]$Value
}

function Get-ScTaskAction {
  param([AllowNull()][object]$Actions)
  $actionList = @($Actions | Where-Object { $null -ne $_ })
  if ($actionList.Count -eq 0) {
    return @{ execute = $null; arguments = $null; workingDirectory = $null }
  }
  $first = $actionList[0]
  $execute = $null
  $arguments = $null
  $workingDirectory = $null
  if ($null -ne $first.PSObject.Properties['Execute']) { $execute = ConvertTo-ScXmlText $first.Execute }
  if ($null -ne $first.PSObject.Properties['Arguments']) { $arguments = ConvertTo-ScXmlText $first.Arguments }
  if ($null -ne $first.PSObject.Properties['WorkingDirectory']) { $workingDirectory = ConvertTo-ScXmlText $first.WorkingDirectory }
  return @{ execute = $execute; arguments = $arguments; workingDirectory = $workingDirectory }
}

function Invoke-ScSlowQuery {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][hashtable]$Params
  )

  switch ($Name) {
    'scheduledTasks' {
      $items = [System.Collections.Generic.List[object]]::new()
      foreach ($task in (Get-ScheduledTask)) {
        $logon = $false
        $boot = $false
        foreach ($trigger in @($task.Triggers)) {
          if ($null -eq $trigger) { continue }
          $cim = $trigger.PSObject.Properties['CimClass']
          if ($null -eq $cim) { continue }
          $className = [string]$cim.Value.CimClassName
          if ($className -eq 'MSFT_TaskLogonTrigger') { $logon = $true }
          if ($className -eq 'MSFT_TaskBootTrigger') { $boot = $true }
        }
        if (-not ($logon -or $boot)) { continue }
        $action = Get-ScTaskAction -Actions $task.Actions
        $items.Add(@{
            taskName         = [string]$task.TaskName
            taskPath         = [string]$task.TaskPath
            state            = [string]$task.State
            enabled          = [bool]$task.Settings.Enabled
            logonTrigger     = $logon
            bootTrigger      = $boot
            execute          = $action.execute
            arguments        = $action.arguments
            workingDirectory = $action.workingDirectory
            author           = [string]$task.Author
            description      = ConvertTo-ScXmlText $task.Description
          })
      }
      return @{ ok = $true; data = @{ scheduledTasks = $items.ToArray() } }
    }
    default {
      return New-ScFailure -Code 'unknown_query' -Message "未知的 slow 查询：$Name"
    }
  }
}
