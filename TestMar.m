%% TestMar
% Test rápido de la función landmask: dibuja un círculo de radio r en
% torno a (lat0,lon0) y comprueba qué puntos del círculo están en tierra.
% Útil para validar visualmente el comportamiento del land-mask antes de
% ejecutar el algoritmo completo de PuntoNemo.

lat0 = 41.56;     % cerca de la costa mediterránea de España
lon0 =  5.6972;
r    = 3;         % radio del círculo en grados

[latC, lonC] = scircle1(lat0, lon0, r);

figure('Name', 'TestMar - landmask sanity check', 'Color', 'w');
geoaxes;
land = readgeotable('landareas.shp');
geoplot(land, 'FaceColor', [0.85 0.85 0.7], 'EdgeColor', [0.4 0.4 0.4]);
hold on;
geoplot(latC, lonC, 'b-', 'LineWidth', 1.8, 'DisplayName', 'Círculo prueba');

% Muestrea puntos dentro del bounding box y marca los que son tierra
[lonQ, latQ] = meshgrid(min(lonC):0.5:max(lonC), min(latC):0.5:max(latC));
latQ = latQ(:); lonQ = lonQ(:);
inCircle = distance(lat0, lon0, latQ, lonQ) <= r;
latQ = latQ(inCircle); lonQ = lonQ(inCircle);
isLand = landmask(latQ, lonQ);   % vectorizado

geoplot(latQ( isLand), lonQ( isLand), 'r.', 'MarkerSize', 8, 'DisplayName', 'Tierra');
geoplot(latQ(~isLand), lonQ(~isLand), 'c.', 'MarkerSize', 6, 'DisplayName', 'Mar');
geobasemap streets;
title(sprintf('TestMar: círculo r=%g° en (%g°, %g°)', r, lat0, lon0));
legend('Location','best');
