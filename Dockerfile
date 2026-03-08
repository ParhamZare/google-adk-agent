# Base Node.js image
FROM node:20-alpine

# Set the working directory inside the container
WORKDIR /usr/src/app

# Copy package.json and package-lock.json first to leverage Docker cache
COPY package*.json ./

# Install dependencies (only production dependencies are needed for running)
RUN npm install

# Copy the rest of the application code
COPY . .

# Change ownership of the app directory to the node user for security
RUN chown -R node:node /usr/src/app
USER node

# Expose port 8000 for the ADK Web Devtools
EXPOSE 8000

# Start the application using ADK's web interface (defaults to port 8000)
CMD [ "npm", "run", "web" ]
