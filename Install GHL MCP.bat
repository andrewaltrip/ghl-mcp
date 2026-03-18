@echo off
title GHL MCP — Install
cd /d "%~dp0"

echo.
echo  Installing GHL MCP Server...
echo.

where node >nul 2>&1
if %errorlevel% neq 0 (
    echo  ERROR: Node.js not found. Install from https://nodejs.org first.
    pause
    exit /b
)

npm install
if %errorlevel% neq 0 (
    echo  npm install failed. Check your internet connection.
    pause
    exit /b
)

echo.
echo  Install complete.
echo.
echo  ══════════════════════════════════════════════════
echo  Next: Update your Claude Desktop config file.
echo.
echo  File location:
echo  %APPDATA%\Claude\claude_desktop_config.json
echo.
echo  Add this to the "mcpServers" section:
echo.
echo  "ghl": {
echo    "command": "node",
echo    "args": ["%~dp0ghl-mcp.js"]
echo  }
echo.
echo  Then fully restart Claude Desktop.
echo  ══════════════════════════════════════════════════
echo.
pause
