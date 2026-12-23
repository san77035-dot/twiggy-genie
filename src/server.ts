import { app } from "./app.js";
import { advanceOrders } from "./shop.js";

const port = Number(process.env.PORT ?? 3000);
const step = Number(process.env.STEP_SECONDS ?? 30);
setInterval(() => advanceOrders(step).catch(console.error), 2000);
app.listen(port, () => console.log(`Twiggy API on http://localhost:${port}`));