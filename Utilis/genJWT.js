const jwt = require("jsonwebtoken")

const genJWT = (id, tokenVersion = 0)=>{
    return jwt.sign(
        {id, v: Number(tokenVersion || 0)},
        process.env.JWT_SECRET,
        {"expiresIn": "1hr"}
    )
}

module.exports = genJWT;
