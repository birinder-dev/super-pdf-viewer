If WScript.Arguments.Count = 0 Then WScript.Quit 1

Dim fso, scriptDir, psScript, filePath, shell, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
psScript = fso.BuildPath(scriptDir, "open-with-super-pdf.ps1")
filePath = WScript.Arguments(0)

Set shell = CreateObject("WScript.Shell")
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & psScript & """ -FilePath """ & filePath & """"
shell.Run cmd, 0, False
