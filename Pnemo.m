%% Pnemo
% Punto de entrada rápido al proyecto: ejecuta el cálculo del Punto Nemo
% en la Tierra con los parámetros por defecto. Para más control, llamar
% directamente a la función PuntoNemo o a los scripts demoTierra /
% demoPlanetaPersonalizado.

[lat, lon, d] = PuntoNemo();

fprintf('Punto Nemo (Tierra): %+.4f°, %+.4f°   d=%.1f km\n', lat, lon, d);
