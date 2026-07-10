@echo off
REM ============================================================
REM  SnipeHead - launcher
REM  Dobel-klik file ini untuk menjalankan dashboard.
REM ============================================================
setlocal
cd /d "%~dp0"

echo [*] Menyiapkan SnipeHead...

REM Aktifkan virtualenv jika ada
if exist ".venv\Scripts\activate.bat" (
    call ".venv\Scripts\activate.bat"
)

REM Pastikan dependency terpasang (diam-diam)
python -c "import fastapi, uvicorn, maigret, fpdf" 1>nul 2>nul
if errorlevel 1 (
    echo [*] Memasang dependency untuk pertama kali...
    python -m pip install -r requirements.txt
)

REM Buka browser setelah jeda singkat
start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8000"

echo [*] Server berjalan di http://127.0.0.1:8000  (tekan Ctrl+C untuk berhenti)
python -m uvicorn app:app --port 8000

endlocal
