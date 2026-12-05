CREATE ROLE gateway LOGIN PASSWORD 'local-gateway';
CREATE ROLE applications LOGIN PASSWORD 'local-applications';
CREATE ROLE allocation LOGIN PASSWORD 'local-allocation';
CREATE DATABASE gateway OWNER gateway;
CREATE DATABASE applications OWNER applications;
CREATE DATABASE allocation OWNER allocation;
REVOKE CONNECT ON DATABASE gateway FROM PUBLIC;
REVOKE CONNECT ON DATABASE applications FROM PUBLIC;
REVOKE CONNECT ON DATABASE allocation FROM PUBLIC;
