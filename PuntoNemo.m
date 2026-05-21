function [latNemo, lonNemo, dNemo, info] = PuntoNemo(varargin)
% PUNTONEMO Calcula el Punto Nemo (polo oceánico de inaccesibilidad).
%
%   El Punto Nemo es el lugar de la superficie de un planeta más alejado de
%   cualquier masa de tierra. En la Tierra está en el Pacífico Sur a
%   ~2688 km de la costa más cercana (48°52.6'S, 123°23.6'W).
%
%   Esta implementación es geométrica (no usa ML): el problema es la
%   búsqueda del círculo vacío máximo sobre una esfera, que es un máximo
%   global de un campo escalar continuo (distancia a la costa). Se resuelve
%   con un esquema coarse-to-fine: grid grueso sobre el planeta para
%   localizar las cuencas oceánicas candidatas, y luego refinamiento por
%   grid local sobre los mejores candidatos.
%
%   Sintaxis:
%       [lat, lon, d] = PuntoNemo()                  % Tierra por defecto
%       [lat, lon, d] = PuntoNemo(Name, Value, ...)  % planeta arbitrario
%       [lat, lon, d, info] = PuntoNemo(...)         % con info adicional
%
%   Parámetros opcionales (Name-Value):
%       'PlanetRadius'   - Radio del planeta en km (def: 6371, Tierra)
%       'Coastlines'     - struct con campos .lat y .lon (vectores con NaN
%                          separando polígonos). Por defecto usa las costas
%                          terrestres de MATLAB (coastlines.mat).
%       'GridResolution' - Paso del grid grueso en grados (def: 2)
%       'NumCandidates'  - Nº de candidatos a refinar (def: 25)
%       'RefineSteps'    - Niveles de refinamiento local (def: 4)
%       'Verbose'        - Mostrar progreso (def: true)
%       'Plot'           - Mostrar gráfico al terminar (def: true)
%
%   Salidas:
%       latNemo, lonNemo - Coordenadas del Punto Nemo (grados)
%       dNemo            - Distancia a la costa más cercana (km)
%       info             - struct con detalles internos:
%                            .candidates  Nx3 [lat lon dist] candidatos
%                            .iterations  niveles de refinamiento usados
%                            .runtime     tiempo total (s)
%                            .coastLat/.coastLon  costas usadas
%                            .planetRadius radio empleado
%
%   Ejemplos:
%       % 1) Punto Nemo en la Tierra
%       [lat, lon, d] = PuntoNemo();
%
%       % 2) Planeta arbitrario (Marte, radio 3389.5 km)
%       coast.lat = [...]; coast.lon = [...];
%       [lat, lon, d] = PuntoNemo('PlanetRadius', 3389.5, ...
%                                  'Coastlines', coast);
%
%   Requisitos: Mapping Toolbox (sólo para visualización con geoplot y
%   coastlines.mat por defecto; el algoritmo en sí es puramente numérico).

% --- 1. Parseo de argumentos ---------------------------------------------
p = inputParser;
addParameter(p, 'PlanetRadius', 6371, @(x) isnumeric(x) && isscalar(x) && x > 0);
addParameter(p, 'Coastlines', [], @(x) isempty(x) || (isstruct(x) && all(isfield(x, {'lat','lon'}))));
addParameter(p, 'GridResolution', 2, @(x) isnumeric(x) && isscalar(x) && x > 0 && x < 45);
addParameter(p, 'NumCandidates', 25, @(x) isnumeric(x) && isscalar(x) && x >= 1);
addParameter(p, 'RefineSteps', 4, @(x) isnumeric(x) && isscalar(x) && x >= 1);
addParameter(p, 'Verbose', true, @(x) islogical(x) || isnumeric(x));
addParameter(p, 'Plot', true, @(x) islogical(x) || isnumeric(x));
parse(p, varargin{:});

R          = p.Results.PlanetRadius;
gridRes    = p.Results.GridResolution;
nCand      = p.Results.NumCandidates;
refineN    = p.Results.RefineSteps;
verbose    = logical(p.Results.Verbose);
doPlot     = logical(p.Results.Plot);

tStart = tic;

% --- 2. Cargar costas ----------------------------------------------------
if isempty(p.Results.Coastlines)
    if verbose, fprintf('[PuntoNemo] Cargando costas de la Tierra...\n'); end
    projDir   = fileparts(mfilename('fullpath'));
    cacheFile = fullfile(projDir, 'data', 'cached_coast.mat');
    if exist(cacheFile, 'file') == 2
        cached = load(cacheFile);
        coastLatRaw = cached.coastLatRaw;
        coastLonRaw = cached.coastLonRaw;
        if verbose, fprintf('[PuntoNemo]   (origen: caché %s)\n', cacheFile); end
    else
        [coastLatRaw, coastLonRaw] = loadEarthCoast(verbose);
        try
            if ~isfolder(fullfile(projDir, 'data')), mkdir(fullfile(projDir, 'data')); end
            save(cacheFile, 'coastLatRaw', 'coastLonRaw');
            if verbose, fprintf('[PuntoNemo]   (guardado caché: %s)\n', cacheFile); end
        catch
        end
    end
else
    coastLatRaw = p.Results.Coastlines.lat(:);
    coastLonRaw = p.Results.Coastlines.lon(:);
end

% Versión sin NaN para el cálculo de distancia (sólo nos importan los
% puntos individuales). Conservamos la versión con NaN para la visualización
% (los NaN funcionan como separadores de polígonos y rompen la línea).
valid    = ~isnan(coastLatRaw) & ~isnan(coastLonRaw);
coastLat = coastLatRaw(valid);
coastLon = coastLonRaw(valid);

if isempty(coastLat)
    % Planeta sin tierra → Nemo Point indefinido; devolvemos antípoda nominal.
    warning('PuntoNemo:NoCoast', 'Sin datos de costa: el planeta es totalmente oceánico.');
    latNemo = 0; lonNemo = 0; dNemo = pi * R;
    info = struct('candidates', [], 'iterations', 0, 'runtime', toc(tStart), ...
                  'coastLat', [], 'coastLon', [], 'planetRadius', R);
    return;
end

% Vectores unitarios 3D de los puntos de costa (cálculo masivo de distancias)
coastVec = latlon2xyz(coastLat, coastLon);

% --- 3. Búsqueda gruesa --------------------------------------------------
if verbose
    fprintf('[PuntoNemo] Fase 1: búsqueda gruesa (paso %.2f°)...\n', gridRes);
end

[lonG, latG] = meshgrid(-180:gridRes:180-gridRes, -90+gridRes/2:gridRes:90-gridRes/2);
latG = latG(:);
lonG = lonG(:);

% Filtrar puntos oceánicos. Si tenemos Image Processing Toolbox (poly2mask)
% usamos rasterización (mucho más rápida que inpolygon en datasets grandes);
% si no, caemos a inpolygon convencional.
isLand = landFilterFast(lonG, latG, coastLonRaw, coastLatRaw);

oceanLat = latG(~isLand);
oceanLon = lonG(~isLand);

if isempty(oceanLat)
    error('PuntoNemo:NoOcean', 'No se encontró ningún punto oceánico en el grid inicial.');
end

% Distancia angular mínima a la costa para cada punto oceánico (vectorizado)
dists = minAngularDist(oceanLat, oceanLon, coastVec) * R;

if verbose
    fprintf('[PuntoNemo]   %d puntos oceánicos evaluados, mejor=%.1f km\n', ...
            numel(dists), max(dists));
end

% Top-K candidatos
[~, idx]     = sort(dists, 'descend');
topK         = idx(1:min(nCand, numel(idx)));
candLat      = oceanLat(topK);
candLon      = oceanLon(topK);
candDist     = dists(topK);

% --- 4. Refinamiento local iterativo -------------------------------------
if verbose
    fprintf('[PuntoNemo] Fase 2: refinamiento local (%d candidatos, %d niveles)...\n', ...
            numel(topK), refineN);
end

bestLat = candLat(1);
bestLon = candLon(1);
bestD   = candDist(1);

for c = 1:numel(topK)
    [lat_c, lon_c, d_c] = refineLocal(candLat(c), candLon(c), ...
                                       coastVec, R, gridRes, refineN, ...
                                       coastLatRaw, coastLonRaw);
    if d_c > bestD
        bestD   = d_c;
        bestLat = lat_c;
        bestLon = lon_c;
    end
end

latNemo = bestLat;
lonNemo = bestLon;
dNemo   = bestD;

% --- 5. Salida y visualización -------------------------------------------
runtime = toc(tStart);
info = struct();
info.candidates    = [candLat, candLon, candDist];
info.iterations    = refineN;
info.runtime       = runtime;
info.coastLat      = coastLatRaw;
info.coastLon      = coastLonRaw;
info.planetRadius  = R;

if verbose
    fprintf('\n[PuntoNemo] === RESULTADO ===\n');
    fprintf('    Latitud   : %+8.4f°\n', latNemo);
    fprintf('    Longitud  : %+8.4f°\n', lonNemo);
    fprintf('    Distancia : %.2f km\n', dNemo);
    fprintf('    Radio R   : %.1f km   (max teórico %.1f km)\n', R, pi*R);
    fprintf('    Tiempo    : %.2f s\n\n', runtime);
end

if doPlot
    plotNemo(latNemo, lonNemo, dNemo, R, coastLatRaw, coastLonRaw, isempty(p.Results.Coastlines));
end

end % PuntoNemo


% =========================================================================
% Subfunciones
% =========================================================================

function [coastLat, coastLon] = loadEarthCoast(verbose)
% Carga las costas de la Tierra. Estrategia en cascada:
%   1) coastlines.mat        (Mapping Toolbox)
%   2) landareas.shp         (Mapping Toolbox, shaperead)
%   3) data/ne_110m_land.json (Natural Earth, no requiere toolbox)
% Solo el método 3 funciona si MATLAB no tiene Mapping Toolbox instalado.

% 1) coastlines.mat
if exist('coastlines.mat', 'file') == 2
    try
        dum = load('coastlines'); %#ok<LOAD>
        if isfield(dum, 'coastlat') && isfield(dum, 'coastlon')
            coastLat = dum.coastlat;
            coastLon = dum.coastlon;
            if verbose, fprintf('[PuntoNemo]   (origen: coastlines.mat)\n'); end
            return;
        end
    catch
    end
end

% 2) landareas.shp con shaperead
if exist('landareas.shp', 'file') == 2 && exist('shaperead', 'file') ~= 0
    try
        s = shaperead('landareas.shp');
        parts = cell(numel(s), 2);
        for i = 1:numel(s)
            parts{i,1} = [s(i).Y(:); NaN];
            parts{i,2} = [s(i).X(:); NaN];
        end
        coastLat = vertcat(parts{:,1});
        coastLon = vertcat(parts{:,2});
        if verbose, fprintf('[PuntoNemo]   (origen: landareas.shp)\n'); end
        return;
    catch
    end
end

% 3) Natural Earth land (GeoJSON, base MATLAB, sin toolbox).
% Probamos en orden 10m → 50m → 110m: cuanto más detalle, mejor el
% Punto Nemo (en 110m faltan islas pequeñas como Ducie o Pitcairn).
projDir = fileparts(mfilename('fullpath'));
candidates = {
    fullfile(projDir, 'data', 'ne_10m_land.json'),  'Natural Earth 10m';
    fullfile(projDir, 'data', 'ne_50m_land.json'),  'Natural Earth 50m';
    fullfile(projDir, 'data', 'ne_110m_land.json'), 'Natural Earth 110m'
    };
% Lista opcional de "complementos" (se concatenan al primero que exista)
addons = {
    fullfile(projDir, 'data', 'ne_10m_minor_islands.json'), 'Natural Earth 10m minor islands'
    };

for k = 1:size(candidates,1)
    fp = candidates{k,1};
    if exist(fp, 'file') == 2
        [coastLat, coastLon] = loadCoastFromGeoJSON(fp);
        if verbose
            fprintf('[PuntoNemo]   (origen: %s, %s)\n', fp, candidates{k,2});
        end
        % Añade islas menores si están disponibles
        for a = 1:size(addons,1)
            fpA = addons{a,1};
            if exist(fpA, 'file') == 2
                [latA, lonA] = loadCoastFromGeoJSON(fpA);
                coastLat = [coastLat; NaN; latA]; %#ok<AGROW>
                coastLon = [coastLon; NaN; lonA]; %#ok<AGROW>
                if verbose
                    fprintf('[PuntoNemo]   + %s (%s)\n', fpA, addons{a,2});
                end
            end
        end
        return;
    end
end

error('PuntoNemo:NoCoastData', ...
      ['No se pudo cargar costas. Opciones:\n' ...
       '  - Instalar Mapping Toolbox, o\n' ...
       '  - Colocar al menos uno de estos en data/ del proyecto:\n' ...
       '      ne_10m_land.json | ne_50m_land.json | ne_110m_land.json\n' ...
       '    Descargas en:\n' ...
       '      https://github.com/martynafford/natural-earth-geojson']);
end


function [coastLat, coastLon] = loadCoastFromGeoJSON(filepath)
% Parser GeoJSON sin toolboxes: lee un FeatureCollection con Polygons /
% MultiPolygons y devuelve lat/lon concatenados con NaN separando polígonos.
j = jsondecode(fileread(filepath));
if ~isfield(j, 'features'), error('GeoJSON sin features'); end

allLat = {}; allLon = {};
for i = 1:numel(j.features)
    geom = j.features(i).geometry;
    rings = {};
    switch geom.type
        case 'Polygon'
            rings = parseRings(geom.coordinates);
        case 'MultiPolygon'
            % coordinates es un array/cell de Polygons; cada Polygon es
            % a su vez array/cell de rings.
            if iscell(geom.coordinates)
                polys = geom.coordinates(:);
            elseif ndims(geom.coordinates) == 4
                polys = num2cell(geom.coordinates, [2 3 4]);
            else
                polys = {geom.coordinates};
            end
            for k = 1:numel(polys)
                pk = polys{k};
                if ndims(pk) == 4, pk = squeeze(pk); end
                rings = [rings; parseRings(pk)]; %#ok<AGROW>
            end
        otherwise
            continue;
    end
    for r = 1:numel(rings)
        ring = rings{r};                       % [N×2] con [lon lat]
        if size(ring,2) ~= 2 || size(ring,1) < 2, continue; end
        allLat{end+1, 1} = [ring(:,2); NaN];   %#ok<AGROW>
        allLon{end+1, 1} = [ring(:,1); NaN];   %#ok<AGROW>
    end
end
coastLat = vertcat(allLat{:});
coastLon = vertcat(allLon{:});
end


function rings = parseRings(coords)
% Polygon coordinates → cell de rings [N×2].
% jsondecode puede entregar el polígono como:
%   - array [R N 2] si todos los rings tienen igual nº de puntos
%   - cell {ring1, ring2, ...} si tienen tamaños distintos
if iscell(coords)
    rings = coords(:);
    for r = 1:numel(rings)
        if ndims(rings{r}) == 3
            rings{r} = squeeze(rings{r});
        end
    end
elseif ndims(coords) == 3
    R = size(coords, 1);
    rings = cell(R, 1);
    for r = 1:R
        rings{r} = squeeze(coords(r,:,:));
    end
elseif ismatrix(coords)
    rings = {coords};
else
    rings = {};
end
end


function xyz = latlon2xyz(lat, lon)
% Convierte coordenadas geográficas (grados) a vectores unitarios 3D.
lat = lat(:) * pi/180;
lon = lon(:) * pi/180;
xyz = [cos(lat).*cos(lon), cos(lat).*sin(lon), sin(lat)];
end


function angDist = minAngularDist(lat, lon, coastVec)
% Distancia angular mínima (radianes) entre cada punto y la costa.
% lat, lon: vectores N×1 de los puntos consulta.
% coastVec: M×3 vectores unitarios de la costa.
% Se procesa en chunks para acotar el pico de memoria de la matriz N×M.
queryVec = latlon2xyz(lat, lon);          % N×3
N        = size(queryVec, 1);
angDist  = zeros(N, 1);

chunk = 1000;
for i = 1:chunk:N
    j = min(i+chunk-1, N);
    dots = queryVec(i:j, :) * coastVec.';      % chunk×M
    dots = max(min(dots, 1), -1);              % seguridad numérica
    angDist(i:j) = acos(max(dots, [], 2));
end
end


function [latBest, lonBest, dBest] = refineLocal(lat0, lon0, coastVec, R, ...
                                                  gridRes, nIter, coastLatRaw, coastLonRaw)
% Refina un candidato mediante búsquedas en grids locales cada vez más finos.
% Optimización: refrescamos en cada iteración un subset "cercano" del
% coastVec a la posición actual (no a la inicial). Esto evita que la
% optimización use coast points obsoletos cuando el refinamiento se mueve.
%
% Saltamos el test inpolygon de tierra: el refinamiento parte de un
% candidato ya en océano (filtrado en la fase gruesa) y el campo de
% "distancia a la costa" es maximizado lejos de la costa, así que el
% optimizador no se mueve hacia tierra.

nKeep      = min(2000, size(coastVec, 1));
halfWindow = gridRes;
step       = gridRes / 5;

latBest = lat0; lonBest = lon0;

% nearVec inicial
nearVec = nearestCoastSubset(latBest, lonBest, coastVec, nKeep);
dBest   = R * minAngularDist(latBest, lonBest, nearVec);

for it = 1:nIter
    [dLon, dLat] = meshgrid(-halfWindow:step:halfWindow, ...
                            -halfWindow:step:halfWindow);
    latsL = latBest + dLat(:);
    lonsL = lonBest + dLon(:);

    % Mantener latitudes dentro de [-90, 90] y enrollar longitudes
    valid = latsL >= -90 & latsL <= 90;
    latsL = latsL(valid);
    lonsL = wrapLon180(lonsL(valid));
    if isempty(latsL), break; end

    dL = R * minAngularDist(latsL, lonsL, nearVec);
    [dMax, k] = max(dL);

    if dMax > dBest
        dBest   = dMax;
        latBest = latsL(k);
        lonBest = lonsL(k);
        % Refresca nearVec si nos hemos movido a la posición actualizada
        nearVec = nearestCoastSubset(latBest, lonBest, coastVec, nKeep);
    end

    halfWindow = step * 2;
    step       = step / 5;
end

% Verificación final: recalcular la distancia contra TODO el coastVec.
% nearVec puede sobrestimar la distancia si justo deja fuera algún punto
% relevante. Esto garantiza que el dBest reportado sea correcto.
dBest = R * minAngularDist(latBest, lonBest, coastVec);
end


function nearVec = nearestCoastSubset(lat, lon, coastVec, nKeep)
% Devuelve los nKeep puntos de coastVec más cercanos a (lat, lon).
qv       = latlon2xyz(lat, lon);
dots     = coastVec * qv(:);
[~, ord] = sort(dots, 'descend');
nearVec  = coastVec(ord(1:nKeep), :);
end


function lon = wrapLon180(lon)
% Envuelve longitudes a [-180, 180). Equivalente a wrapTo180 pero sin
% depender de Mapping Toolbox.
lon = mod(lon + 180, 360) - 180;
end


function isLand = landFilterFast(lonQ, latQ, coastLon, coastLat)
% Filtra puntos de tierra. Usa poly2mask (Image Processing Toolbox) para
% rasterizar las costas en un bitmap y hacer lookup O(1) por punto.
% Cae a inpolygon si poly2mask no está disponible.
%
% poly2mask es ~100× más rápido que inpolygon en datasets con cientos de
% miles de vértices (10m Natural Earth ≈ 411k puntos).

if exist('poly2mask', 'file') == 2
    % Rasteriza a 0.25° (1440×720) → ~28 km por píxel en el ecuador.
    % Suficiente para distinguir mar/tierra al filtrar el grid grueso de 2°.
    nLon = 1440; nLat = 720;
    xPix = (coastLon + 180) * (nLon/360);
    yPix = (90 - coastLat) * (nLat/180);
    bw   = false(nLat, nLon);
    % Procesa cada polígono separado por NaN
    nanIdx = find(isnan(coastLon) | isnan(coastLat));
    edges  = [0; nanIdx(:); numel(coastLon)+1];
    for k = 1:numel(edges)-1
        s = edges(k) + 1;
        e = edges(k+1) - 1;
        if e - s < 2, continue; end
        try
            bw = bw | poly2mask(xPix(s:e), yPix(s:e), nLat, nLon);
        catch
            % polígonos degenerados — se ignoran
        end
    end
    % Lookup por píxel para cada query
    xq = (lonQ + 180) * (nLon/360);
    yq = (90 - latQ) * (nLat/180);
    xq = max(1, min(nLon, round(xq + 0.5)));
    yq = max(1, min(nLat, round(yq + 0.5)));
    isLand = bw(sub2ind(size(bw), yq, xq));
else
    isLand = inpolygon(lonQ, latQ, coastLon, coastLat);
end
end


function plotNemo(latN, lonN, dN, R, coastLat, coastLon, isEarth)
% Visualiza el resultado: costas, Punto Nemo y círculo vacío máximo.
figure('Name', 'Punto Nemo', 'Color', 'w');

% Ángulo del círculo (radio angular en grados)
angR_deg = (dN / R) * 180/pi;

if isEarth && exist('geoplot', 'file') == 2
    geoaxes;
    geoplot(coastLat, coastLon, '-', 'Color', [0.4 0.4 0.4], 'LineWidth', 0.5);
    hold on;
    geoplot(latN, lonN, 'p', 'MarkerSize', 22, 'MarkerFaceColor', 'r', ...
            'MarkerEdgeColor', 'k', 'LineWidth', 1.2);
    if exist('scircle1', 'file') == 2
        [cLat, cLon] = scircle1(latN, lonN, angR_deg);
        geoplot(cLat, cLon, 'r--', 'LineWidth', 1.6);
    end
    geobasemap streets;
    title(sprintf('Punto Nemo: (%.3f°, %.3f°)  —  %.1f km a la costa', ...
                  latN, lonN, dN));
else
    % Planeta no terrestre: proyección lat/lon plana
    plot(coastLon, coastLat, '.', 'Color', [0.4 0.4 0.4], 'MarkerSize', 3);
    hold on;
    plot(lonN, latN, 'pr', 'MarkerSize', 22, 'MarkerFaceColor', 'r', ...
         'MarkerEdgeColor', 'k', 'LineWidth', 1.2);
    % Círculo aproximado en proyección equirectangular (ilustrativo)
    th = linspace(0, 2*pi, 200);
    plot(lonN + angR_deg*cos(th)./max(cosd(latN),0.05), latN + angR_deg*sin(th), ...
         'r--', 'LineWidth', 1.5);
    axis equal; grid on;
    xlim([-180 180]); ylim([-90 90]);
    xlabel('Longitud (°)'); ylabel('Latitud (°)');
    title(sprintf('Punto Nemo (planeta R=%.0f km): (%.3f°, %.3f°)  —  %.1f km', ...
                  R, latN, lonN, dN));
end
end
