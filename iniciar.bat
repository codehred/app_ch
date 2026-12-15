@echo off
cd /d "%~dp0"
echo Iniciando detector YOLO (127.0.0.1:8000) y Charola POS (puerto 3000)...
start "Charola - Detector YOLO" cmd /k ".venv\Scripts\python.exe -m uvicorn detector:app --host 127.0.0.1 --port 8000 --reload"
start "Charola - Servidor Web" cmd /k "npm start"
echo Listo. Abre http://localhost:3000 en tu navegador.
