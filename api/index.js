const server = require("../server");

module.exports = (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const route = url.searchParams.get("route");
  if (route) {
    url.searchParams.delete("route");
    request.url = `/api/${route}${url.search ? url.search : ""}`;
  }
  server.emit("request", request, response);
};
