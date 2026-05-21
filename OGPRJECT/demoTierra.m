%% demoTierra
% Demo de PuntoNemo aplicado a la Tierra.
% Compara el resultado con el valor de referencia conocido:
%   Punto Nemo "real": 48°52.6'S, 123°23.6'W  →  (-48.876, -123.393)
%   Distancia conocida a la costa: ~2688 km

clear; clc;

[lat, lon, d, info] = PuntoNemo( ...
    'GridResolution', 2, ...
    'NumCandidates', 30, ...
    'RefineSteps', 5);

% Valor de referencia para comparar
latRef = -48.876;
lonRef = -123.393;
dRef   = 2688;

dErr = haversine(lat, lon, latRef, lonRef, info.planetRadius);

fprintf('--- Comparación con referencia ---\n');
fprintf('  Encontrado : (%+8.4f, %+8.4f)  d=%.1f km\n', lat, lon, d);
fprintf('  Referencia : (%+8.4f, %+8.4f)  d=%.1f km\n', latRef, lonRef, dRef);
fprintf('  Distancia entre ambos: %.1f km\n', dErr);
fprintf('  Tiempo total: %.2f s\n', info.runtime);


function d = haversine(lat1, lon1, lat2, lon2, R)
% Distancia great-circle entre dos puntos (grados), en km.
lat1 = lat1*pi/180; lat2 = lat2*pi/180;
dlat = lat2 - lat1;
dlon = (lon2 - lon1)*pi/180;
a = sin(dlat/2).^2 + cos(lat1).*cos(lat2).*sin(dlon/2).^2;
d = 2*R*asin(min(sqrt(a),1));
end
