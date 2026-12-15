@echo off
rem Double-click to start the site and the Cloudflare tunnel in this window.
cd /d "%~dp0"
powershell -noexit -executionpolicy bypass -file "%~dp0start-online.ps1"
