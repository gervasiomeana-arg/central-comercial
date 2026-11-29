@echo off
title Comparar la IA local de Central Comercial
cd /d "%~dp0"
echo Compara Qwen 3.5 2B con Qwen 3.5 4B en la PC.
echo La descarga del 4B puede ocupar aproximadamente 3,3 GB.
echo La evaluacion usa casos simulados y no envia mensajes de prueba.
set "CENTRAL_EVALUATE_LOCAL_AI=true"
call INICIAR_CENTRAL_COMERCIAL.bat
