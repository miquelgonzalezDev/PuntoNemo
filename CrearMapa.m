land = readgeotable("landareas.shp");

lat0 = 45.4215;
lon0 = -75.6972;
r = 1;
[lat,lon] = scircle1(lat0,lon0,r);

figure
geoplot(lat, lon, 'LineWidth', 2, 'DisplayName', 'Circular Region');
hold on

geoplot(land,'DisplayName', 'Land Areas');
[xq,yq] = meshgrid(min(lat):1:max(lat),min(lon):1:max(lon));
