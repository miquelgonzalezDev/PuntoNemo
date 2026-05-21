%% CrearMapa
% Utilidad de visualización: dibuja el mapa mundial con las áreas
% terrestres rellenas y opcionalmente superpone un círculo y su centro.
% No realiza cálculo del Punto Nemo (para eso usar PuntoNemo).

lat0 = 0;
lon0 = 0;
r    = 30;        % radio del círculo en grados

land = readgeotable('landareas.shp');

figure('Name', 'CrearMapa', 'Color', 'w');
geoaxes;
geoplot(land, 'FaceColor', [0.85 0.85 0.7], 'EdgeColor', [0.4 0.4 0.4]);
hold on;

[latC, lonC] = scircle1(lat0, lon0, r);
geoplot(latC, lonC, 'b-', 'LineWidth', 2, 'DisplayName', 'Región circular');
geoplot(lat0, lon0, 'bp', 'MarkerSize', 14, 'MarkerFaceColor', 'b', ...
        'DisplayName', 'Centro');

geobasemap streets;
title(sprintf('Mapa con círculo de radio %g° centrado en (%g°, %g°)', r, lat0, lon0));
legend('Location','best');
