function descargarCostas()
% DESCARGARCOSTAS Descarga los datos de costa de Natural Earth a data/.
%
%   Bajar manualmente los 4 archivos GeoJSON que usa PuntoNemo cuando no
%   tienes Mapping Toolbox instalado. Sólo hace falta correrlo una vez.

projDir = fileparts(mfilename('fullpath'));
dataDir = fullfile(projDir, 'data');
if ~isfolder(dataDir)
    mkdir(dataDir);
end

base = 'https://raw.githubusercontent.com/martynafford/natural-earth-geojson/master';
files = {
    '110m/physical/ne_110m_land.json',          'ne_110m_land.json';
    '50m/physical/ne_50m_land.json',            'ne_50m_land.json';
    '10m/physical/ne_10m_land.json',            'ne_10m_land.json';
    '10m/physical/ne_10m_minor_islands.json',   'ne_10m_minor_islands.json';
    };

for k = 1:size(files,1)
    url   = [base '/' files{k,1}];
    local = fullfile(dataDir, files{k,2});
    if exist(local, 'file') == 2
        fprintf('[ya existe]    %s\n', files{k,2});
        continue;
    end
    fprintf('Descargando %s ... ', files{k,2});
    try
        websave(local, url);
        info = dir(local);
        fprintf('ok (%.1f MB)\n', info.bytes/1e6);
    catch ME
        fprintf('FALLO: %s\n', ME.message);
    end
end
end
