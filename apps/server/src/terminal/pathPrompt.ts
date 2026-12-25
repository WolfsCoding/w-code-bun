/**
 * W Code's PowerShell prompt, which shows the folder as chips. It runs as a startup command, since
 * Windows PowerShell takes those even when its policy disallows .ps1 files. The page draws the
 * shapes between the chips and reads the folder back from them.
 */
export const pathPrompt = String.raw`
function Global:__WCode-FormatPathPrompt([string]$path, [int]$columns) {
	$separator = [IO.Path]::DirectorySeparatorChar
	# PowerShell 5.1 needs the explicit array to select the StringSplitOptions overload.
	$path = $path -replace '[\x00-\x1f\x7f-\x9f]', '?'
	$parts = $path.Split([char[]]$separator, [StringSplitOptions]::RemoveEmptyEntries)
	if ($path.StartsWith('\\')) {
		$parts[0] = '\\' + $parts[0]
	}

	# Reserve the left cap and the spaced chevron. Each chip adds two spaces and a separator.
	$budget = [Math]::Max(10, [int]($columns * 0.6)) - 3
	$ellipsis = [char]0x2026
	$first = $parts.Length - 1
	$remaining = $budget - $parts[$first].Length - 3
	while ($first -gt 0) {
		$cost = $parts[$first - 1].Length + 3
		$reserve = if ($first -gt 1) { 4 } else { 0 }
		if ($remaining -lt $cost + $reserve) { break }
		$remaining -= $cost
		$first--
	}
	if ($remaining -lt 0) {
		$start = 1 - $remaining
		if ([char]::IsLowSurrogate($parts[-1][$start])) { $start++ }
		$parts = @("$ellipsis" + $parts[-1].Substring($start))
	}
	elseif ($first -gt 0) {
		$parts = $parts[$first..($parts.Length - 1)]
		if ($remaining -ge 4) {
			$parts = @("$ellipsis") + $parts
		}
	}

	$esc = [char]27
	$leftCap = [char]0xe0b6
	$arrow = [char]0xe0b0
	$rightCap = [char]0xe0b4
	$chevron = [char]0x276f
	$parents = @('44;62;89', '54;81;122', '62;99;147')
	$result = ''
	for ($i = 0; $i -lt $parts.Length; $i++) {
		$current = $i -eq $parts.Length - 1
		$background = if ($current) { '117;170;255' } else { $parents[$i % $parents.Length] }
		$foreground = if ($current) { '15;30;52' } else { '238;244;255' }
		if ($i -eq 0) {
			$result += "$esc[49;38;2;$($background)m$leftCap"
		}
		else {
			$result += "$esc[48;2;$background;38;2;$($previous)m$arrow"
		}
		$result += "$esc[48;2;$background;38;2;$($foreground)m $($parts[$i]) "
		$previous = $background
	}
	return "$result$esc[49;38;2;$($previous)m$rightCap $esc[38;2;255;255;255m$chevron$esc[0m "
}

if ($ExecutionContext.SessionState.LanguageMode -eq 'FullLanguage' -and $Host.UI.SupportsVirtualTerminal) {
	$global:__WCodeOriginalPrompt = $function:Prompt
	function Global:Prompt {
		$original = $global:__WCodeOriginalPrompt.Invoke()
		if ($pwd.Provider.Name -eq 'FileSystem' -and "$original" -ceq "PS $pwd> ") {
			return __WCode-FormatPathPrompt $pwd.Path $Host.UI.RawUI.WindowSize.Width
		}
		return $original
	}
}
`;
