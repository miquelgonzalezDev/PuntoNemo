%% demoPlanetaPersonalizado
% Ejemplo de uso de PuntoNemo sobre un planeta arbitrario.
%
% Genera un planeta sintético "Aquaria":
%   - Radio  : 4500 km  (entre Marte y la Tierra)
%   - Tierra : 3 continentes circulares aleatorios + 1 archipiélago
% y calcula su Punto Nemo.

clear; clc;
rng(42); % reproducibilidad

% --- 1) Parámetros del planeta -------------------------------------------
R_aquaria = 4500;   % km

% --- 2) Generar costas sintéticas ----------------------------------------
% Cada continente se representa como un polígono cerrado en lat/lon.
% Polígonos consecutivos se separan con NaN (convención MATLAB).

coast.lat = [];
coast.lon = [];

% Tres continentes circulares grandes
continentes = [ ...
     20,  -40,  25;   % lat, lon, radio en grados
    -30,   80,  30;
     45,  160,  20];

for i = 1:size(continentes,1)
    th = linspace(0, 2*pi, 80);
    cLat = continentes(i,1) + continentes(i,3)*cos(th);
    cLon = continentes(i,2) + continentes(i,3)*sin(th)./max(cosd(continentes(i,1)), 0.2);
    coast.lat = [coast.lat; cLat(:); NaN];
    coast.lon = [coast.lon; cLon(:); NaN];
end

% Archipiélago al sur
for i = 1:6
    cx = -120 + 15*randn;
    cy = -60 + 8*randn;
    r  = 2 + 2*rand;
    th = linspace(0, 2*pi, 30);
    coast.lat = [coast.lat; (cy + r*cos(th))'; NaN];
    coast.lon = [coast.lon; (cx + r*sin(th))'; NaN];
end

% --- 3) Calcular Punto Nemo ----------------------------------------------
fprintf('Calculando Punto Nemo en planeta Aquaria (R=%g km)...\n', R_aquaria);

[lat, lon, d, info] = PuntoNemo( ...
    'PlanetRadius', R_aquaria, ...
    'Coastlines',   coast, ...
    'GridResolution', 3, ...
    'NumCandidates', 20, ...
    'RefineSteps', 4);

fprintf('\nPunto Nemo de Aquaria:\n');
fprintf('  Coordenadas: (%+.3f°, %+.3f°)\n', lat, lon);
fprintf('  Distancia a la costa: %.1f km\n', d);
fprintf('  Fraccion del radio:   %.3f  (max teorico = pi = %.3f)\n', ...
        d / R_aquaria, pi);
