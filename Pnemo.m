
land = landmask(0,0);
land
geoplot(lat,lon,"LineWidth",2)
geobasemap streets
lat0 = 45.4215;
lon0 = -75.6972;
r = 4;
[lat,lon] = scircle1(lat0,lon0,r);